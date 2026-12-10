//! `server_resign_watch`: one run at startup, then one after each verified webhook delivery and
//! each poll interval, until the caller stops it.

use std::net::SocketAddr;
use std::ops::ControlFlow;
use std::time::Duration;

use super::receipt::{ResignReceipt, ResignRequest, ResignTrigger};
use super::webhook::Listener;
use super::{run, signing};
use crate::{Client, Error, ErrorDetails, Mode, Outcome, Progress, Recovery, ServerStep};

/// The shortest poll interval.
pub const MIN_POLL: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub struct WatchRequest {
    pub server: Option<String>,
    /// As [`ResignRequest::identity`].
    pub identity: Option<String>,
    /// Where to accept the server's webhook deliveries.
    pub listen: Option<SocketAddr>,
    /// How often to ask the server; at least [`MIN_POLL`].
    pub poll: Option<Duration>,
    /// The webhook endpoint's signing secret, which deliveries are checked with; `listen` needs
    /// it.
    pub webhook_secret: Option<String>,
}

/// How a watch learns that a run is due.
enum Schedule {
    /// Deliveries to the listener, and the poll interval when there is one.
    Listen(Listener, Option<Duration>),
    Poll(Duration),
}

impl Client {
    /// Runs [`Client::server_resign`] once, then again after each verified webhook delivery and
    /// each poll interval, one run at a time; deliveries that arrive during a run cause one more
    /// run. Each run's result goes to `on_run`, failures included, and the watch goes on until
    /// `on_run` returns `ControlFlow::Break`.
    ///
    /// # Errors
    ///
    /// Before the first run: `InvalidArgument` without `listen` or `poll`, or for a poll interval
    /// under [`MIN_POLL`]; `PreconditionFailed` off macOS, without Apple's signing tools, or for
    /// `listen` without `webhook_secret`; `Unavailable` when `listen` cannot be bound.
    pub fn server_resign_watch(
        &mut self,
        request: WatchRequest,
        on_run: &mut dyn FnMut(Result<Outcome<ResignReceipt>, Error>) -> ControlFlow<()>,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<(), Error> {
        if let Some(poll) = request.poll
            && poll < MIN_POLL
        {
            return Err(too_short(&format!("{}s", poll.as_secs())));
        }
        signing(&self.settings)?;
        let schedule = match (request.listen, request.poll) {
            (Some(address), poll) => {
                let secret = request.webhook_secret.ok_or_else(no_secret)?;
                Schedule::Listen(Listener::start(address, secret)?, poll)
            }
            (None, Some(poll)) => Schedule::Poll(poll),
            (None, None) => {
                return Err(Error::invalid_argument(
                    "watching needs a webhook address to listen on, a poll interval, or both",
                ));
            }
        };
        let address = match &schedule {
            Schedule::Listen(listener, _) => Some(listener.address()),
            Schedule::Poll(_) => None,
        };
        progress(Progress::Server(ServerStep::Watch { address, poll: request.poll }));
        let once = ResignRequest {
            server: request.server,
            app: None,
            identity: request.identity,
            mode: Mode::Apply,
        };
        let mut trigger = ResignTrigger::Startup;
        loop {
            if on_run(run(&self.settings, &once, trigger, progress)).is_break() {
                return Ok(());
            }
            trigger = match &schedule {
                Schedule::Listen(listener, poll) => listener.wait(*poll)?,
                Schedule::Poll(poll) => {
                    std::thread::sleep(*poll);
                    ResignTrigger::Poll
                }
            };
        }
    }
}

/// A poll interval: a whole number of seconds (`s`), minutes (`m`), or hours (`h`), such as
/// `15m`, and at least [`MIN_POLL`].
///
/// # Errors
///
/// `InvalidArgument` for anything else.
pub fn parse_interval(text: &str) -> Result<Duration, Error> {
    let malformed = || {
        Error::invalid_argument(format!(
            "`{text}` is not an interval: write a whole number and s, m, or h, such as 15m"
        ))
        .with_details(ErrorDetails {
            argument: Some("poll".into()),
            value: Some(text.into()),
            ..Default::default()
        })
    };
    let unit = match text.chars().last() {
        Some('s') => 1,
        Some('m') => 60,
        Some('h') => 3600,
        _ => return Err(malformed()),
    };
    let number = &text[..text.len() - 1];
    if number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(malformed());
    }
    let seconds =
        number.parse::<u64>().ok().and_then(|n| n.checked_mul(unit)).ok_or_else(malformed)?;
    let interval = Duration::from_secs(seconds);
    if interval < MIN_POLL {
        return Err(too_short(text));
    }
    Ok(interval)
}

fn too_short(text: &str) -> Error {
    Error::invalid_argument(format!(
        "polling every {text} is too often; poll at most once a minute (1m)"
    ))
    .with_details(ErrorDetails {
        argument: Some("poll".into()),
        value: Some(text.into()),
        ..Default::default()
    })
}

fn no_secret() -> Error {
    Error::precondition(
        "listening for webhooks needs the endpoint's signing secret, so pkg can tell the server's \
         deliveries from anyone else's",
    )
    .with_details(ErrorDetails { argument: Some("listen".into()), ..Default::default() })
    .recover(Recovery::WebhookSecret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intervals_are_a_whole_number_of_seconds_minutes_or_hours() {
        assert_eq!(parse_interval("15m").unwrap(), Duration::from_secs(900));
        assert_eq!(parse_interval("1h").unwrap(), Duration::from_secs(3600));
        assert_eq!(parse_interval("90s").unwrap(), Duration::from_secs(90));
        assert_eq!(parse_interval("60s").unwrap(), MIN_POLL);
        for malformed in ["", "m", "15", "1d", "-1m", "1.5h", "+5m", " 5m", "99999999999999999999h"]
        {
            let error = parse_interval(malformed).unwrap_err();
            assert_eq!(error.kind, crate::ErrorKind::InvalidArgument, "{malformed}");
            assert_eq!(error.details.argument.as_deref(), Some("poll"));
        }
    }

    #[test]
    fn polling_more_than_once_a_minute_is_refused() {
        for short in ["59s", "0m", "0h"] {
            let error = parse_interval(short).unwrap_err();
            assert!(error.message.contains("at most once a minute"), "{short}: {error}");
        }
    }
}
