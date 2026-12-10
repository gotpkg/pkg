//! The listener for the server's webhook deliveries: just enough HTTP/1.1 to read one `POST` per
//! connection, its HMAC-SHA256 signature checked in constant time, and an answer at once. Each
//! connection is answered on a thread of its own within a deadline, so a slow client delays nobody
//! else. Each delivery that should start a run is passed to the watch, which coalesces those that
//! arrive during a run.

use std::collections::{HashSet, VecDeque};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

use super::receipt::ResignTrigger;
use crate::server::oauth::now_seconds;
use crate::{Error, ErrorDetails};

/// How far a delivery's timestamp may be from this machine's clock.
const MAX_SKEW_SECONDS: u64 = 300;
/// The largest body read; the server's events are a few kilobytes.
const MAX_BODY: u64 = 1 << 20;
const MAX_LINE: u64 = 8 << 10;
const MAX_HEADERS: usize = 100;
/// How many delivery IDs are remembered to ignore repeats.
const REMEMBERED: usize = 1024;
/// How long one connection may take to send its whole request.
const REQUEST_DEADLINE: Duration = Duration::from_secs(10);
/// The most connections answered at once; more are turned away with 503.
const MAX_CONNECTIONS: usize = 32;
/// How often the listener checks whether the watch has ended while nobody connects.
const IDLE: Duration = Duration::from_millis(50);

/// A listening socket and the thread that answers it; dropping it stops the thread.
pub(super) struct Listener {
    address: SocketAddr,
    deliveries: Receiver<()>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Listener {
    /// Listens on `address`, checking deliveries against `secret`.
    ///
    /// # Errors
    ///
    /// `Unavailable` when the address cannot be bound.
    pub(super) fn start(address: SocketAddr, secret: String) -> Result<Listener, Error> {
        let unavailable = |error: std::io::Error| {
            Error::unavailable(format!("cannot listen for webhooks on {address}: {error}"))
                .with_details(ErrorDetails {
                    argument: Some("listen".into()),
                    value: Some(address.to_string()),
                    ..Default::default()
                })
        };
        let socket = TcpListener::bind(address).map_err(unavailable)?;
        socket.set_nonblocking(true).map_err(unavailable)?;
        let bound = socket.local_addr().map_err(unavailable)?;
        let (sender, deliveries) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = Arc::clone(&stop);
        let secret: Arc<[u8]> = Arc::from(secret.into_bytes());
        let thread = std::thread::spawn(move || serve(&socket, &secret, &sender, &stopped));
        Ok(Listener { address: bound, deliveries, stop, thread: Some(thread) })
    }

    /// The address it listens on, with the port the system chose for port 0.
    pub(super) fn address(&self) -> SocketAddr {
        self.address
    }

    /// Waits for a delivery, taking every other one that is already waiting with it, or for
    /// `poll` to pass.
    pub(super) fn wait(&self, poll: Option<Duration>) -> Result<ResignTrigger, Error> {
        let received = match poll {
            Some(poll) => self.deliveries.recv_timeout(poll),
            None => self.deliveries.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match received {
            Ok(()) => {
                while self.deliveries.try_recv().is_ok() {}
                Ok(ResignTrigger::Webhook)
            }
            Err(RecvTimeoutError::Timeout) => Ok(ResignTrigger::Poll),
            Err(RecvTimeoutError::Disconnected) => {
                Err(Error::internal("the webhook listener stopped"))
            }
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Accepts connections until the watch ends, answering each on a thread of its own. Those
/// threads end by their deadline, so the watch never waits for them.
fn serve(socket: &TcpListener, secret: &Arc<[u8]>, deliveries: &Sender<()>, stop: &AtomicBool) {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let open = Arc::new(AtomicUsize::new(0));
    while !stop.load(Ordering::Relaxed) {
        // A failed accept, such as a connection reset before it was taken, affects only that
        // connection.
        let Ok((stream, _)) = socket.accept() else {
            std::thread::sleep(IDLE);
            continue;
        };
        if open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            open.fetch_sub(1, Ordering::SeqCst);
            respond(stream, 503);
            continue;
        }
        let (secret, seen, open) = (Arc::clone(secret), Arc::clone(&seen), Arc::clone(&open));
        let deliveries = deliveries.clone();
        std::thread::spawn(move || {
            answer(stream, &secret, &seen, &deliveries);
            open.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

fn answer(stream: TcpStream, secret: &[u8], seen: &Mutex<Seen>, deliveries: &Sender<()>) {
    let answer = match read(&stream, Instant::now() + REQUEST_DEADLINE) {
        Ok(delivery) => {
            let mut seen = seen.lock().unwrap_or_else(PoisonError::into_inner);
            judge(&delivery, secret, now_seconds(), &mut seen)
        }
        Err(status) => Answer { status, run: false },
    };
    respond(stream, answer.status);
    // A delivery that arrives as the watch ends has nobody left to start a run for.
    if answer.run {
        let _ = deliveries.send(());
    }
}

/// One request as the listener reads it.
#[derive(Debug, Default)]
struct Delivery {
    method: String,
    /// Names lowercased.
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Delivery {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }
}

/// The status to answer with, and whether the delivery starts a run.
#[derive(Debug, PartialEq, Eq)]
struct Answer {
    status: u16,
    run: bool,
}

/// Reads one request by `deadline`; the status to refuse it with when it cannot be read.
fn read(stream: &TcpStream, deadline: Instant) -> Result<Delivery, u16> {
    stream.set_nonblocking(false).map_err(|_| 400u16)?;
    let mut reader = BufReader::new(Deadline { stream, until: deadline });
    let request_line = line(&mut reader)?;
    let method = request_line.split_whitespace().next().ok_or(400u16)?.to_string();
    let mut delivery = Delivery { method, ..Delivery::default() };
    loop {
        let header = line(&mut reader)?;
        if header.is_empty() {
            break;
        }
        if delivery.headers.len() == MAX_HEADERS {
            return Err(431);
        }
        let (name, value) = header.split_once(':').ok_or(400u16)?;
        delivery.headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
    if delivery.method != "POST" {
        return Ok(delivery);
    }
    let length: u64 =
        delivery.header("content-length").ok_or(411u16)?.parse().map_err(|_| 400u16)?;
    if length > MAX_BODY {
        return Err(413);
    }
    reader.take(length).read_to_end(&mut delivery.body).map_err(status)?;
    if delivery.body.len() as u64 != length {
        return Err(400);
    }
    Ok(delivery)
}

/// One line without its line ending.
fn line(reader: &mut impl BufRead) -> Result<String, u16> {
    let mut bytes = Vec::new();
    reader.take(MAX_LINE + 1).read_until(b'\n', &mut bytes).map_err(status)?;
    if !bytes.ends_with(b"\n") {
        return Err(if bytes.len() as u64 > MAX_LINE { 431 } else { 400 });
    }
    let text = String::from_utf8(bytes).map_err(|_| 400u16)?;
    Ok(text.trim_end_matches(['\r', '\n']).to_string())
}

/// The status for a request that could not be read: 408 when it took too long.
fn status(error: io::Error) -> u16 {
    match error.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => 408,
        _ => 400,
    }
}

/// A connection's reads, each allowed only the time left until `until`.
struct Deadline<'a> {
    stream: &'a TcpStream,
    until: Instant,
}

impl Read for Deadline<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let left = self.until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        let mut stream = self.stream;
        stream.read(buffer)
    }
}

/// What to answer a delivery: 405 for anything but `POST`; 401 unless it carries the secret's
/// signature of its timestamp and body and that timestamp is within 5 minutes of `now`; 200 for a
/// test delivery and 202 for any other, which starts a run unless its ID was seen before.
fn judge(delivery: &Delivery, secret: &[u8], now: u64, seen: &mut Seen) -> Answer {
    let refuse = |status| Answer { status, run: false };
    if delivery.method != "POST" {
        return refuse(405);
    }
    let timestamp = delivery.header("pkg-webhook-timestamp").unwrap_or_default();
    let signature = delivery
        .header("pkg-webhook-signature")
        .and_then(|value| value.strip_prefix("sha256="))
        .and_then(unhex);
    let signed =
        signature.is_some_and(|signature| verify(secret, timestamp, &delivery.body, &signature));
    let fresh = timestamp.parse::<u64>().is_ok_and(|sent| sent.abs_diff(now) <= MAX_SKEW_SECONDS);
    if !signed || !fresh {
        return refuse(401);
    }
    let event: serde_json::Value = serde_json::from_slice(&delivery.body).unwrap_or_default();
    if event["type"] == "webhook.test" {
        return refuse(200);
    }
    let new = delivery.header("pkg-webhook-id").is_none_or(|id| seen.insert(id));
    Answer { status: 202, run: new }
}

/// Whether `signature` is the HMAC-SHA256, keyed with `secret`, of `<timestamp>.<body>`, compared
/// in constant time.
fn verify(secret: &[u8], timestamp: &str, body: &[u8], signature: &[u8]) -> bool {
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret) else {
        return false;
    };
    mac.update(timestamp.as_bytes());
    mac.update(b".");
    mac.update(body);
    mac.verify_slice(signature).is_ok()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(text.get(index..index + 2)?, 16).ok())
        .collect()
}

fn respond(mut stream: TcpStream, status: u16) {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        401 => "Unauthorized",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        411 => "Length Required",
        413 => "Content Too Large",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "Bad Request",
    };
    let allow = if status == 405 { "Allow: POST\r\n" } else { "" };
    // The sender may already have gone, or stopped reading; there is nobody else to tell.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let _ = write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\n{allow}Content-Length: 0\r\nConnection: close\r\n\r\n"
    );
    let _ = stream.flush();
}

/// The delivery IDs seen most recently.
#[derive(Default)]
struct Seen {
    order: VecDeque<String>,
    ids: HashSet<String>,
}

impl Seen {
    /// Remembers `id`; whether it is new.
    fn insert(&mut self, id: &str) -> bool {
        if !self.ids.insert(id.to_string()) {
            return false;
        }
        self.order.push_back(id.to_string());
        if self.order.len() > REMEMBERED
            && let Some(oldest) = self.order.pop_front()
        {
            self.ids.remove(&oldest);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"pkgw_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
    const NOW: u64 = 1_796_000_000;

    fn signature(secret: &[u8], timestamp: &str, body: &[u8]) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(secret).unwrap();
        mac.update(format!("{timestamp}.").as_bytes());
        mac.update(body);
        let bytes = mac.finalize().into_bytes();
        format!("sha256={}", bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>())
    }

    fn delivery(id: &str, kind: &str, timestamp: u64, signed_with: &[u8]) -> Delivery {
        let body = format!(r#"{{"id":"{id}","type":"{kind}","data":{{}}}}"#).into_bytes();
        let timestamp = timestamp.to_string();
        Delivery {
            method: "POST".into(),
            headers: vec![
                ("pkg-webhook-id".into(), id.into()),
                ("pkg-webhook-event".into(), kind.into()),
                ("pkg-webhook-timestamp".into(), timestamp.clone()),
                ("pkg-webhook-signature".into(), signature(signed_with, &timestamp, &body)),
            ],
            body,
        }
    }

    /// Sends `delivery` to `address` as HTTP and returns the status it was answered with.
    fn send(address: SocketAddr, delivery: &Delivery) -> u16 {
        let mut stream = TcpStream::connect(address).unwrap();
        let mut request = format!(
            "{} /hooks HTTP/1.1\r\nContent-Length: {}\r\n",
            delivery.method,
            delivery.body.len()
        );
        for (name, value) in &delivery.headers {
            request.push_str(&format!("{name}: {value}\r\n"));
        }
        request.push_str("\r\n");
        stream.write_all(request.as_bytes()).unwrap();
        stream.write_all(&delivery.body).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer.split_whitespace().nth(1).unwrap().parse().unwrap()
    }

    #[test]
    fn a_slow_client_delays_no_signed_delivery() {
        let listener =
            Listener::start("127.0.0.1:0".parse().unwrap(), "pkgw_secret".into()).unwrap();
        let mut slow = TcpStream::connect(listener.address()).unwrap();
        slow.write_all(b"POST /hooks HTTP/1.1\r\nContent-Len").unwrap();
        std::thread::sleep(Duration::from_millis(100));
        let started = Instant::now();
        let signed = delivery("d1", "reprovision.needed", now_seconds(), b"pkgw_secret");
        assert_eq!(send(listener.address(), &signed), 202);
        assert_eq!(listener.wait(Some(Duration::from_secs(2))).unwrap(), ResignTrigger::Webhook);
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        let dropped = Instant::now();
        drop(listener);
        assert!(dropped.elapsed() < Duration::from_secs(1), "dropping waited for the slow client");
        drop(slow);
    }

    #[test]
    fn a_request_still_arriving_at_its_deadline_is_cut_off() {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = socket.local_addr().unwrap();
        std::thread::spawn(move || {
            let mut client = TcpStream::connect(address).unwrap();
            while client.write_all(b"P").is_ok() {
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        let (stream, _) = socket.accept().unwrap();
        let started = Instant::now();
        assert_eq!(read(&stream, Instant::now() + Duration::from_millis(300)).unwrap_err(), 408);
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
    }

    fn judged(delivery: &Delivery) -> Answer {
        judge(delivery, SECRET, NOW, &mut Seen::default())
    }

    #[test]
    fn a_delivery_signed_with_the_secret_is_accepted_and_starts_a_run() {
        let accepted = Answer { status: 202, run: true };
        assert_eq!(judged(&delivery("d1", "reprovision.needed", NOW, SECRET)), accepted);
        assert_eq!(judged(&delivery("d1", "device.enabled", NOW - 300, SECRET)), accepted);
        assert_eq!(judged(&delivery("d1", "device.enrolled", NOW + 300, SECRET)), accepted);
    }

    #[test]
    fn a_delivery_signed_with_another_secret_or_changed_after_signing_is_refused() {
        let refused = Answer { status: 401, run: false };
        assert_eq!(judged(&delivery("d1", "reprovision.needed", NOW, b"pkgw_other")), refused);
        let mut tampered = delivery("d1", "reprovision.needed", NOW, SECRET);
        tampered.body.push(b' ');
        assert_eq!(judged(&tampered), refused);
        let mut moved = delivery("d1", "reprovision.needed", NOW, SECRET);
        moved.headers[2].1 = (NOW - 1).to_string();
        assert_eq!(judged(&moved), refused, "the timestamp is signed too");
        for header in ["pkg-webhook-signature", "pkg-webhook-timestamp"] {
            let mut unsigned = delivery("d1", "reprovision.needed", NOW, SECRET);
            unsigned.headers.retain(|(name, _)| name != header);
            assert_eq!(judged(&unsigned), refused, "{header}");
        }
        let mut bare = delivery("d1", "reprovision.needed", NOW, SECRET);
        let value = bare.headers[3].1.trim_start_matches("sha256=").to_string();
        bare.headers[3].1 = value;
        assert_eq!(judged(&bare), refused, "the signature needs its sha256= prefix");
    }

    #[test]
    fn a_delivery_more_than_five_minutes_from_the_clock_is_refused() {
        let refused = Answer { status: 401, run: false };
        assert_eq!(judged(&delivery("d1", "reprovision.needed", NOW - 301, SECRET)), refused);
        assert_eq!(judged(&delivery("d1", "reprovision.needed", NOW + 301, SECRET)), refused);
    }

    #[test]
    fn a_test_delivery_and_a_repeated_one_start_nothing() {
        assert_eq!(
            judged(&delivery("t1", "webhook.test", NOW, SECRET)),
            Answer { status: 200, run: false }
        );
        let mut seen = Seen::default();
        let first = delivery("d1", "reprovision.needed", NOW, SECRET);
        assert!(judge(&first, SECRET, NOW, &mut seen).run);
        let retried = delivery("d1", "reprovision.needed", NOW + 60, SECRET);
        assert_eq!(judge(&retried, SECRET, NOW, &mut seen), Answer { status: 202, run: false });
    }

    #[test]
    fn only_post_is_accepted() {
        let get = Delivery { method: "GET".into(), ..Delivery::default() };
        assert_eq!(judged(&get), Answer { status: 405, run: false });
    }

    #[test]
    fn repeats_are_remembered_for_the_most_recent_deliveries_only() {
        let mut seen = Seen::default();
        for index in 0..=REMEMBERED {
            assert!(seen.insert(&format!("d{index}")));
        }
        assert!(!seen.insert(&format!("d{REMEMBERED}")));
        assert!(seen.insert("d0"), "the oldest was forgotten");
    }
}
