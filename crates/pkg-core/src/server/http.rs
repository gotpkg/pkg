//! The transport under the generated server client: blocking requests on pkg's HTTP stack, with
//! the server's bearer credential, streamed binary bodies, and RFC 9457 problems as errors.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::time::Duration;

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Serialize;
use serde::de::DeserializeOwned;
use ureq::http::{Request, Response};
use ureq::{Agent, SendBody};

pub(crate) use ureq::http::Method;

use crate::Error;
use crate::server::origin::Origin;

/// What a request sends.
pub(crate) enum Body<'a, B> {
    None,
    Json(&'a B),
    /// Exactly `length` bytes from `reader`, without holding them in memory.
    Stream {
        reader: &'a mut dyn Read,
        length: u64,
        content_type: &'a str,
    },
}

/// A failed request.
#[derive(Debug)]
pub(crate) enum ApiError {
    /// No complete answer arrived, so whether the server acted is unknown.
    Transport(String),
    /// The server answered with an error status.
    Problem(Problem),
    /// A success status with a body the contract does not allow.
    Malformed { status: u16, problem: String },
}

/// An error answer: RFC 9457's fields when the server sent a problem document.
#[derive(Clone, Debug)]
pub(crate) struct Problem {
    pub status: u16,
    /// The stable code, such as `current.changed`; empty when the answer was not a problem.
    pub code: String,
    pub detail: String,
    /// Seconds to wait, from `Retry-After`.
    pub retry_after: Option<u64>,
}

impl ApiError {
    /// Whether the server answered at all; a transport failure leaves the outcome unknown.
    pub(crate) fn problem(&self) -> Option<&Problem> {
        match self {
            ApiError::Problem(problem) => Some(problem),
            _ => None,
        }
    }

    /// Whether repeating the same request can succeed: no answer, or the server asked for time.
    pub(crate) fn transient(&self) -> bool {
        match self {
            ApiError::Transport(_) => true,
            ApiError::Problem(problem) => matches!(problem.status, 408 | 429 | 500..=599),
            ApiError::Malformed { .. } => false,
        }
    }
}

/// One server and one credential.
pub(crate) struct Http {
    agent: Agent,
    origin: Origin,
    bearer: Option<String>,
}

impl Http {
    /// A client for `origin` that sends `bearer` with every request.
    ///
    /// # Errors
    ///
    /// `PreconditionFailed` when the environment's proxy cannot be used.
    pub(crate) fn new(
        origin: Origin,
        bearer: Option<String>,
        environment: &BTreeMap<OsString, OsString>,
    ) -> Result<Http, Error> {
        let agent = Agent::config_builder()
            .proxy(crate::catalog::proxy(environment)?)
            .timeout_connect(Some(Duration::from_secs(30)))
            .timeout_recv_response(Some(Duration::from_secs(300)))
            .timeout_recv_body(Some(Duration::from_secs(300)))
            .http_status_as_error(false)
            .user_agent(concat!("pkg/", env!("CARGO_PKG_VERSION")))
            .build()
            .into();
        Ok(Http { agent, origin, bearer })
    }

    pub(crate) fn origin(&self) -> &Origin {
        &self.origin
    }

    /// `method` on `path` (absolute on the server's origin, such as `/api/apps`), with the answer's
    /// JSON body as `T`; `()` for an empty one.
    ///
    /// # Errors
    ///
    /// See [`ApiError`].
    pub(crate) fn call<B: Serialize, T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        headers: &[(&str, &str)],
        body: Body<'_, B>,
    ) -> Result<T, ApiError> {
        let mut url = self.origin.url(path);
        for (index, (name, value)) in query.iter().enumerate() {
            url.push(if index == 0 { '?' } else { '&' });
            url.push_str(&utf8_percent_encode(name, QUERY).to_string());
            url.push('=');
            url.push_str(&utf8_percent_encode(value, QUERY).to_string());
        }
        let mut request =
            Request::builder().method(method).uri(&url).header("Accept", "application/json");
        if let Some(bearer) = &self.bearer {
            request = request.header("Authorization", format!("Bearer {bearer}"));
        }
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = match body {
            Body::None => self.agent.run(build(request, ())?),
            Body::Json(value) => {
                let json = serde_json::to_vec(value).map_err(|error| {
                    ApiError::Transport(format!("cannot encode the request: {error}"))
                })?;
                let request = request.header("Content-Type", "application/json");
                self.agent.run(build(request, json)?)
            }
            Body::Stream { reader, length, content_type } => {
                let mut limited = reader.take(length);
                let request = request
                    .header("Content-Type", content_type)
                    .header("Content-Length", length.to_string());
                self.agent.run(build(request, SendBody::from_reader(&mut limited))?)
            }
        };
        let response = response.map_err(|error| ApiError::Transport(error.to_string()))?;
        answer(response)
    }

    /// POSTs an `application/x-www-form-urlencoded` form to an absolute URL, as OAuth's token and
    /// revocation endpoints take it, without the bearer credential.
    ///
    /// # Errors
    ///
    /// See [`ApiError`].
    pub(crate) fn form<T: DeserializeOwned>(
        &self,
        url: &str,
        fields: &[(&str, &str)],
    ) -> Result<T, ApiError> {
        let body = fields
            .iter()
            .map(|(name, value)| {
                format!(
                    "{}={}",
                    utf8_percent_encode(name, QUERY),
                    utf8_percent_encode(value, QUERY)
                )
            })
            .collect::<Vec<_>>()
            .join("&");
        let request = Request::builder()
            .method(Method::POST)
            .uri(url)
            .header("Accept", "application/json")
            .header("Content-Type", "application/x-www-form-urlencoded");
        let response = self
            .agent
            .run(build(request, body)?)
            .map_err(|error| ApiError::Transport(error.to_string()))?;
        answer(response)
    }

    /// GETs `path` and writes the answer's body to `sink` as it arrives, however long the whole
    /// body takes, as long as no read waits more than `idle`: a binary download such as an IPA.
    /// Returns how many bytes it wrote.
    ///
    /// # Errors
    ///
    /// See [`ApiError`]; `Transport` also when the body stops before its end or stalls for `idle`.
    pub(crate) fn download(
        &self,
        path: &str,
        sink: &mut dyn Write,
        idle: Duration,
    ) -> Result<u64, ApiError> {
        let mut request = Request::builder()
            .method(Method::GET)
            .uri(self.origin.url(path))
            .header("Accept", "application/octet-stream");
        if let Some(bearer) = &self.bearer {
            request = request.header("Authorization", format!("Bearer {bearer}"));
        }
        // However long the whole body takes, each read may wait only `idle`.
        let request = self
            .agent
            .configure_request(build(request, ())?)
            .timeout_recv_body(None)
            .timeout_per_read(Some(idle))
            .build();
        let response =
            self.agent.run(request).map_err(|error| ApiError::Transport(error.to_string()))?;
        if !response.status().is_success() {
            return Err(problem(response));
        }
        let mut body = response.into_body().into_reader();
        io::copy(&mut body, sink)
            .map_err(|error| ApiError::Transport(format!("the download was cut off: {error}")))
    }
}

fn build<T>(builder: ureq::http::request::Builder, body: T) -> Result<Request<T>, ApiError> {
    builder
        .body(body)
        .map_err(|error| ApiError::Transport(format!("cannot build the request: {error}")))
}

fn answer<T: DeserializeOwned>(response: Response<ureq::Body>) -> Result<T, ApiError> {
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(problem(response));
    }
    let text = response
        .into_body()
        .read_to_string()
        .map_err(|error| ApiError::Transport(format!("the answer was cut off: {error}")))?;
    let json = if text.trim().is_empty() { "null" } else { &text };
    serde_json::from_str(json).map_err(|error| ApiError::Malformed {
        status,
        problem: format!("its answer is not what pkg expects: {error}"),
    })
}

/// An error answer as a [`Problem`].
fn problem(response: Response<ureq::Body>) -> ApiError {
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get("Retry-After")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse().ok());
    let text = match response.into_body().read_to_string() {
        Ok(text) => text,
        Err(error) => return ApiError::Transport(format!("the answer was cut off: {error}")),
    };
    let document: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    let field = |name: &str| document[name].as_str().unwrap_or_default().to_string();
    let first = |names: &[&str]| names.iter().map(|name| field(name)).find(|text| !text.is_empty());
    // A problem document (RFC 9457), or an OAuth error answer (RFC 6749 section 5.2).
    let detail = first(&["detail", "error_description", "title"])
        .unwrap_or_else(|| format!("it answered HTTP {status}"));
    let code = first(&["code", "error"]).unwrap_or_default();
    ApiError::Problem(Problem { status, code, detail, retry_after })
}

/// Everything but RFC 3986's unreserved characters, so values survive as one query component.
const QUERY: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

/// `value` percent-encoded as one path segment.
pub(crate) fn segment(value: &str) -> String {
    utf8_percent_encode(value, QUERY).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_segments_cannot_escape_their_segment() {
        assert_eq!(segment("Sam+1@Example.com"), "Sam%2B1%40Example.com");
        assert_eq!(segment("../apps"), "..%2Fapps");
    }

    #[test]
    fn only_unanswered_or_overloaded_requests_are_transient() {
        let problem = |status| {
            ApiError::Problem(Problem {
                status,
                code: String::new(),
                detail: String::new(),
                retry_after: None,
            })
        };
        assert!(ApiError::Transport("reset".into()).transient());
        assert!(problem(503).transient());
        assert!(problem(429).transient());
        assert!(!problem(409).transient());
        assert!(!ApiError::Malformed { status: 200, problem: String::new() }.transient());
    }

    /// A server on 127.0.0.1 that answers one request as `length` bytes long but sends only
    /// `sent`, as `chunks` pieces `pause` apart, and then holds the connection open.
    fn trickling(length: usize, sent: usize, chunks: usize, pause: Duration) -> Http {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = Origin::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                line.clear();
            }
            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n");
            stream.write_all(head.as_bytes()).unwrap();
            for _ in 0..chunks {
                let _ = stream.write_all(&vec![7; sent / chunks]);
                let _ = stream.flush();
                std::thread::sleep(pause);
            }
            std::thread::sleep(Duration::from_secs(5));
        });
        Http::new(origin, None, &BTreeMap::new()).unwrap()
    }

    #[test]
    fn a_download_that_keeps_arriving_completes_however_long_it_takes() {
        let http = trickling(8, 8, 8, Duration::from_millis(100));
        let mut sink = Vec::new();
        let written = http.download("/ipa", &mut sink, Duration::from_millis(500)).unwrap();
        assert_eq!((written, sink.len()), (8, 8));
    }

    #[test]
    fn a_download_that_stalls_fails_and_may_be_retried() {
        let http = trickling(8, 4, 1, Duration::from_millis(10));
        let started = std::time::Instant::now();
        let error = http.download("/ipa", &mut Vec::new(), Duration::from_millis(300)).unwrap_err();
        assert!(error.transient(), "{error:?}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
