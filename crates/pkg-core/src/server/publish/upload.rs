//! Sending an IPA to the server's staging area in parts, retrying and resuming, then publishing it.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use sha2::{Digest, Sha256};

use crate::server::api::{PublicationReceipt, PublicationRequest, Upload, UploadCreate};
use crate::server::http::ApiError;
use crate::server::ipa::Ipa;
use crate::server::session::Session;
use crate::{Error, ErrorDetails, Progress, ServerStep};

/// How many times one request is tried before the upload gives up.
const ATTEMPTS: u32 = 4;
/// The first pause before a retry; each later one doubles. `Retry-After` overrides it, up to
/// [`MAX_PAUSE`].
const FIRST_PAUSE: Duration = Duration::from_millis(250);
const MAX_PAUSE: Duration = Duration::from_secs(30);

/// A file to upload: an IPA, its size, and its SHA-256 as 64 lowercase hexadecimal digits.
pub(crate) struct Payload<'a> {
    pub path: &'a Path,
    pub size: u64,
    pub sha256: &'a str,
}

impl<'a> Payload<'a> {
    pub(crate) fn of(ipa: &'a Ipa) -> Payload<'a> {
        Payload { path: &ipa.path, size: ipa.size, sha256: &ipa.sha256 }
    }
}

/// The key that makes a repeated upload of the same IPA find the same staging area.
fn idempotency_key(payload: &Payload<'_>) -> String {
    format!("pkg-ipa-{}", payload.sha256)
}

/// Creates (or finds) the upload for `payload` and sends every part the server does not have yet.
pub(crate) fn send(
    session: &Session,
    payload: &Payload<'_>,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<Upload, Error> {
    let api = session.api();
    let create = UploadCreate {
        idempotency_key: idempotency_key(payload),
        sha256: payload.sha256.to_string(),
        size: payload.size,
    };
    let mut upload = retrying(session, 0, progress, |_| api.create_upload(&create))?;
    if upload.state != "staged" {
        return Ok(upload);
    }
    let part_size = positive(upload.part_size, "partSize")?;
    let parts = positive(upload.part_count, "partCount")?;
    let unreadable = |error: io::Error| unreadable(payload.path, &error);
    let mut file = File::open(payload.path).map_err(unreadable)?;
    for part in 1..=parts {
        if upload.received_parts.contains(&part) {
            continue;
        }
        let offset = (part - 1) * part_size;
        let length = part_size.min(payload.size.saturating_sub(offset));
        let digest = part_digest(&mut file, offset, length).map_err(unreadable)?;
        progress(Progress::Server(ServerStep::Upload { part, parts }));
        let mut attempt = 1;
        loop {
            file.seek(SeekFrom::Start(offset)).map_err(unreadable)?;
            match api.put_upload_part(&upload.id, part, &digest, &mut file, length) {
                Ok(_) => break,
                Err(error) if part_retryable(&error) && attempt < ATTEMPTS => {
                    let problem = describe(&error);
                    progress(Progress::Server(ServerStep::Retry {
                        part,
                        attempt,
                        problem: &problem,
                    }));
                    pause(&error, attempt);
                    attempt += 1;
                    // The part may have arrived before the connection broke, or while the server
                    // finished writing an earlier attempt.
                    if let Ok(current) = api.get_upload(&upload.id) {
                        if current.received_parts.contains(&part) {
                            upload = current;
                            break;
                        }
                        upload = current;
                    }
                }
                Err(error) => return Err(session.error(error)),
            }
        }
    }
    Ok(upload)
}

/// Whether sending a part again can succeed: no answer, an overloaded server, or the server still
/// writing an earlier request for the same part, such as one whose answer was lost. No other
/// conflict is worth repeating.
fn part_retryable(error: &ApiError) -> bool {
    error.transient()
        || error.problem().is_some_and(|problem| {
            problem.status == 409 && problem.code == "upload.part-in-progress"
        })
}

/// Sends the app icon as the catalog artwork; a refusal is a warning, not a failure.
pub(crate) fn send_artwork(
    session: &Session,
    upload: &Upload,
    icon: &[u8],
    progress: &mut dyn FnMut(Progress<'_>),
) -> Option<String> {
    progress(Progress::Server(ServerStep::Artwork));
    let length = icon.len() as u64;
    match session.api().put_upload_artwork(&upload.id, &mut &icon[..], length) {
        Ok(_) => None,
        Err(error) => Some(format!("the app icon was not used as artwork: {}", describe(&error))),
    }
}

/// How publication ended.
pub(crate) struct Published {
    pub receipt: PublicationReceipt,
    /// Whether an earlier attempt's answer was lost and the upload was found already published.
    pub recovered: bool,
}

/// Asks the server to publish the upload. When an attempt's outcome is unknown, the upload is
/// read before trying again, so a lost answer never leads to a second publication.
pub(crate) fn publish(
    session: &Session,
    upload: &Upload,
    request: &PublicationRequest,
    progress: &mut dyn FnMut(Progress<'_>),
) -> Result<Published, Error> {
    progress(Progress::Server(ServerStep::Publish));
    let api = session.api();
    let mut recovered = false;
    let mut attempt = 1;
    loop {
        match api.publish_upload(&upload.id, request) {
            Ok(receipt) => return Ok(Published { receipt, recovered }),
            Err(error) if error.transient() && attempt < ATTEMPTS => {
                pause(&error, attempt);
                attempt += 1;
                let current = retrying(session, 0, progress, |_| api.get_upload(&upload.id))?;
                match current.state.as_str() {
                    "published" => recovered = true,
                    "staged" => {}
                    state => {
                        return Err(Error::precondition(format!(
                            "{}'s upload is {state}, so it cannot be published",
                            session.origin()
                        ))
                        .with_details(ErrorDetails {
                            server: Some(session.origin().to_string()),
                            reason: Some(format!("upload.{state}")),
                            ..Default::default()
                        }));
                    }
                }
            }
            Err(error) => return Err(session.error(error)),
        }
    }
}

/// `call` until it succeeds, fails for good, or runs out of attempts.
pub(crate) fn retrying<T>(
    session: &Session,
    part: u64,
    progress: &mut dyn FnMut(Progress<'_>),
    mut call: impl FnMut(u32) -> Result<T, ApiError>,
) -> Result<T, Error> {
    let mut attempt = 1;
    loop {
        match call(attempt) {
            Ok(value) => return Ok(value),
            Err(error) if error.transient() && attempt < ATTEMPTS => {
                let problem = describe(&error);
                progress(Progress::Server(ServerStep::Retry { part, attempt, problem: &problem }));
                pause(&error, attempt);
                attempt += 1;
            }
            Err(error) => return Err(session.error(error)),
        }
    }
}

fn pause(error: &ApiError, attempt: u32) {
    let asked = error.problem().and_then(|problem| problem.retry_after).map(Duration::from_secs);
    let backoff = FIRST_PAUSE * 2u32.saturating_pow(attempt.saturating_sub(1));
    std::thread::sleep(asked.unwrap_or(backoff).min(MAX_PAUSE));
}

fn describe(error: &ApiError) -> String {
    match error {
        ApiError::Transport(problem) => problem.clone(),
        ApiError::Problem(problem) => format!("HTTP {}: {}", problem.status, problem.detail),
        ApiError::Malformed { problem, .. } => problem.clone(),
    }
}

/// `sha-256=:<base64>:` (RFC 9530) of `length` bytes at `offset`.
fn part_digest(file: &mut File, offset: u64, length: u64) -> io::Result<String> {
    file.seek(SeekFrom::Start(offset))?;
    let mut hasher = Sha256::new();
    let mut remaining = file.take(length);
    let mut buffer = vec![0; 1 << 16];
    let mut copied = 0u64;
    loop {
        let count = match remaining.read(&mut buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
        copied += count as u64;
    }
    if copied != length {
        return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
    }
    Ok(format!("sha-256=:{}:", STANDARD.encode(hasher.finalize())))
}

fn positive(value: i64, field: &str) -> Result<u64, Error> {
    u64::try_from(value).ok().filter(|value| *value > 0).ok_or_else(|| {
        Error::unavailable(format!("the server's upload has an unusable {field}: {value}"))
    })
}

fn unreadable(path: &Path, error: &io::Error) -> Error {
    Error::precondition(format!("cannot read {}: {error}", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_parts_digest_covers_exactly_its_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("app.ipa");
        std::fs::write(&path, b"0123456789").unwrap();
        let mut file = File::open(&path).unwrap();
        let expected = format!("sha-256=:{}:", STANDARD.encode(Sha256::digest(b"4567")));
        assert_eq!(part_digest(&mut file, 4, 4).unwrap(), expected);
        assert!(part_digest(&mut file, 8, 4).is_err());
    }

    #[test]
    fn of_the_conflicts_only_a_part_still_being_written_is_sent_again() {
        let conflict = |code: &str| {
            ApiError::Problem(crate::server::http::Problem {
                status: 409,
                code: code.into(),
                detail: String::new(),
                retry_after: Some(5),
            })
        };
        assert!(part_retryable(&conflict("upload.part-in-progress")));
        assert!(!part_retryable(&conflict("upload.part-conflict")));
        assert!(!part_retryable(&conflict("upload.closed")));
        assert!(part_retryable(&ApiError::Transport("reset".into())));
    }
}
