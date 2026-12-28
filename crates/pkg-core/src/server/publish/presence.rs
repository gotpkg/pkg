//! The presence schemes a build of pkg declares: read from the server before `prepare`, chosen
//! with pkg's own first, and handed to `prepare` alone.

use super::request::PresenceSchemes;
use crate::server::http::ApiError;
use crate::server::session::Session;
use crate::{Error, ErrorDetails, Recovery};

/// The variable `prepare` receives the chosen schemes in, comma-separated.
pub(super) const VARIABLE: &str = "PKG_PRESENCE_SCHEMES";

/// The most query schemes iOS lets an app declare in `LSApplicationQueriesSchemes`.
const LIMIT: usize = 25;

/// Reads the server's presence schemes with the publishing credential and chooses the ones to
/// declare.
///
/// # Errors
///
/// The server's refusals as every request's; `PreconditionFailed` for a server without the
/// operation; `Unavailable` for an answer whose entries are not presence schemes.
pub(super) fn read(session: &Session) -> Result<PresenceSchemes, Error> {
    let origin = session.origin();
    let list = session.api().list_presence_schemes().map_err(|error| match error {
        ApiError::Problem(problem) if problem.status == 404 => Error::precondition(format!(
            "{origin} is too old to list presence schemes; upgrade the server to publish pkg with \
             `presence-schemes-from-server`"
        ))
        .with_details(ErrorDetails {
            server: Some(origin.to_string()),
            reason: (!problem.code.is_empty()).then_some(problem.code),
            http_status: Some(problem.status),
            ..Default::default()
        }),
        error => session.error(error),
    })?;
    let malformed = std::iter::once(&list.pkg_scheme)
        .chain(&list.schemes)
        .find(|scheme| !is_presence_scheme(scheme));
    if let Some(scheme) = malformed {
        return Err(Error::unavailable(format!(
            "{origin} answered, but `{scheme}` in its presence schemes is not `pkg-` and 64 \
             lowercase hexadecimal digits"
        ))
        .with_details(ErrorDetails { server: Some(origin.to_string()), ..Default::default() })
        .recover(Recovery::RetryNetwork));
    }
    Ok(select(list.pkg_scheme, list.schemes))
}

/// `pkg-` and the lowercase hexadecimal SHA-256 of a bundle identifier.
fn is_presence_scheme(scheme: &str) -> bool {
    scheme.strip_prefix("pkg-").is_some_and(|digest| {
        digest.len() == 64 && digest.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// pkg's own scheme, then the others in the order given without repeats, the first `LIMIT`
/// included and the rest omitted.
fn select(pkg_scheme: String, schemes: Vec<String>) -> PresenceSchemes {
    let mut chosen = vec![pkg_scheme];
    for scheme in schemes {
        if !chosen.contains(&scheme) {
            chosen.push(scheme);
        }
    }
    let omitted = chosen.split_off(chosen.len().min(LIMIT));
    PresenceSchemes { included: chosen, omitted }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scheme(n: usize) -> String {
        format!("pkg-{n:064x}")
    }

    #[test]
    fn pkg_comes_first_repeats_are_left_out_and_25_are_kept() {
        let mut schemes: Vec<String> = (1..=30).map(scheme).collect();
        schemes.insert(3, scheme(0));
        schemes.push(scheme(2));
        let selected = select(scheme(0), schemes);
        assert_eq!(selected.included, (0..25).map(scheme).collect::<Vec<_>>());
        assert_eq!(selected.omitted, (25..=30).map(scheme).collect::<Vec<_>>());
    }

    #[test]
    fn a_short_list_omits_nothing() {
        let selected = select(scheme(7), vec![scheme(1), scheme(7)]);
        assert_eq!(selected.included, [scheme(7), scheme(1)]);
        assert!(selected.omitted.is_empty());
    }

    #[test]
    fn only_pkg_and_a_lowercase_sha256_is_a_presence_scheme() {
        assert!(is_presence_scheme(&scheme(42)));
        let upper = format!("pkg-{}", "A".repeat(64));
        for refused in ["https", "pkg-", &upper, &scheme(1)[..67], &format!("{}0", scheme(1))] {
            assert!(!is_presence_scheme(refused), "{refused}");
        }
    }
}
