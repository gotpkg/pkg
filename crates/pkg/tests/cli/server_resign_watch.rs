//! `pkg server resign --listen`: a running pkg that re-signs at startup and after each delivery
//! the server signs, and refuses the deliveries it does not.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Child, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use hmac::{Hmac, KeyInit, Mac};
use serde_json::Value;
use sha2::Sha256;

use crate::server_fixture::{MEMBER, now};
use crate::support::{Fixture, assert_matches_output_schema};

const SECRET: &str = "pkgw_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const WAIT: Duration = Duration::from_secs(30);

/// A running `pkg server resign` and the lines it writes; dropping it kills the process.
struct Watching {
    child: Child,
    stdout: Receiver<String>,
    stderr: Receiver<String>,
    printed: Vec<String>,
}

impl Watching {
    fn start(fixture: &Fixture, args: &[&str]) -> Watching {
        let mut command =
            fixture.command(args, &[("PKG_SERVER_WEBHOOK_SECRET", Some(SECRET.as_ref()))]);
        let mut child =
            command.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().expect("pkg runs");
        let lines = |stream: Box<dyn Read + Send>| {
            let (sender, receiver) = mpsc::channel();
            std::thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(Result::ok) {
                    if sender.send(line).is_err() {
                        return;
                    }
                }
            });
            receiver
        };
        let stdout = lines(Box::new(child.stdout.take().expect("stdout")));
        let stderr = lines(Box::new(child.stderr.take().expect("stderr")));
        Watching { child, stdout, stderr, printed: Vec::new() }
    }

    /// The next stderr line that starts with `prefix`, keeping every line it reads.
    fn stderr_line(&mut self, prefix: &str) -> String {
        loop {
            let line = self.stderr.recv_timeout(WAIT).unwrap_or_else(|_| {
                panic!(
                    "no stderr line starting {prefix:?}; it printed:\n{}",
                    self.printed.join("\n")
                )
            });
            self.printed.push(line.clone());
            if line.starts_with(prefix) {
                return line;
            }
        }
    }

    /// The next run's receipt.
    fn receipt(&mut self) -> Value {
        let line = self.stdout.recv_timeout(WAIT).unwrap_or_else(|_| {
            while let Ok(line) = self.stderr.try_recv() {
                self.printed.push(line);
            }
            panic!("no receipt; stderr:\n{}", self.printed.join("\n"))
        });
        serde_json::from_str(&line).unwrap_or_else(|error| panic!("{error}: {line}"))
    }
}

impl Drop for Watching {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// A delivery as the server signs it: its headers and body, signed with `secret` at `timestamp`.
fn delivery(
    id: &str,
    kind: &str,
    timestamp: u64,
    secret: &str,
) -> (Vec<(String, String)>, Vec<u8>) {
    let body = serde_json::json!({
        "id": id, "type": kind, "createdAt": "2026-12-09T12:00:00Z", "origin": "https://pkg.example.com", "data": {},
    })
    .to_string()
    .into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(format!("{timestamp}.").as_bytes());
    mac.update(&body);
    let signature: String =
        mac.finalize().into_bytes().iter().map(|byte| format!("{byte:02x}")).collect();
    let headers = vec![
        ("Pkg-Webhook-Id".to_string(), id.to_string()),
        ("Pkg-Webhook-Event".to_string(), kind.to_string()),
        ("Pkg-Webhook-Timestamp".to_string(), timestamp.to_string()),
        ("Pkg-Webhook-Signature".to_string(), format!("sha256={signature}")),
    ];
    (headers, body)
}

/// Sends one request and returns the status it was answered with.
fn send(
    address: SocketAddr,
    method: &str,
    (headers, body): &(Vec<(String, String)>, Vec<u8>),
) -> u16 {
    let mut stream = TcpStream::connect(address).expect("the listener");
    let mut request = format!(
        "{method} /hooks/pkg HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
        body.len()
    );
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes()).unwrap();
    stream.write_all(body).unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    answer
        .split_whitespace()
        .nth(1)
        .and_then(|status| status.parse().ok())
        .unwrap_or_else(|| panic!("{answer}"))
}

fn pending_reads(fixture: &Fixture) -> usize {
    fixture.server().requests_to("GET", "/api/provisioning/pending").len()
}

#[test]
fn listening_re_signs_at_startup_and_after_each_signed_delivery_only() {
    let fixture = Fixture::seeded();
    let args = ["server", "resign", "--listen", "127.0.0.1:0", "--poll", "1h", "--output", "json"];
    let mut watching = Watching::start(&fixture, &args);
    let listening = watching.stderr_line("Listening for webhooks on ");
    let address: SocketAddr = listening.rsplit(' ').next().unwrap().parse().unwrap();
    assert_eq!(watching.stderr_line("Checking the server every "), "Checking the server every 1h");

    let startup = watching.receipt();
    assert_matches_output_schema(&["server", "resign"], &startup);
    assert_eq!(startup["trigger"], "startup");
    assert_eq!(startup["apps"].as_array().map(Vec::len), Some(2), "{startup}");
    assert_eq!(pending_reads(&fixture), 1);

    fixture.server().state().add_device(
        MEMBER,
        "00008101-000E1234ABCD5678",
        "Noah's iPad",
        "enabled",
    );
    let first = delivery("delivery-1", "reprovision.needed", now(), SECRET);
    assert_eq!(send(address, "POST", &first), 202);
    let after = watching.receipt();
    assert_eq!(after["trigger"], "webhook");
    assert_eq!(after["apps"][0]["devicesAdded"], serde_json::json!(["00008101-000E1234ABCD5678"]));
    assert_eq!(pending_reads(&fixture), 2);

    assert_eq!(
        send(address, "POST", &delivery("delivery-2", "reprovision.needed", now(), "pkgw_other")),
        401
    );
    assert_eq!(
        send(address, "POST", &delivery("delivery-3", "reprovision.needed", now() - 600, SECRET)),
        401
    );
    assert_eq!(send(address, "POST", &delivery("delivery-4", "webhook.test", now(), SECRET)), 200);
    assert_eq!(send(address, "POST", &first), 202, "a repeat is accepted again");
    assert_eq!(send(address, "GET", &(Vec::new(), Vec::new())), 405);
    std::thread::sleep(Duration::from_millis(500));
    assert!(watching.stdout.try_recv().is_err(), "none of them started a run");
    assert_eq!(pending_reads(&fixture), 2);

    let everything = format!("{}\n{}", watching.printed.join("\n"), fixture.tool_env());
    assert!(!everything.contains(SECRET), "the webhook secret leaked");
}

#[test]
fn deliveries_during_a_run_cause_one_more_run() {
    let fixture = Fixture::seeded();
    // The fake server answers nothing while the test holds its state, so the startup run waits
    // for its first answer until every delivery is in.
    let busy = fixture.server().state();
    let args = ["server", "resign", "--listen", "127.0.0.1:0", "--output", "json"];
    let mut watching = Watching::start(&fixture, &args);
    let listening = watching.stderr_line("Listening for webhooks on ");
    let address: SocketAddr = listening.rsplit(' ').next().unwrap().parse().unwrap();
    for id in ["a", "b", "c"] {
        assert_eq!(send(address, "POST", &delivery(id, "device.enabled", now(), SECRET)), 202);
    }
    drop(busy);
    assert_eq!(watching.receipt()["trigger"], "startup");
    assert_eq!(watching.receipt()["trigger"], "webhook");
    std::thread::sleep(Duration::from_millis(500));
    assert!(watching.stdout.try_recv().is_err(), "the deliveries made one run, not three");
}
