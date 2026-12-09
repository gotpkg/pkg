//! A server's origin: the one name a server has, in the form its discovery document gives it.

use std::fmt;

use ureq::http::Uri;

use crate::{Error, ErrorDetails};

/// `https://host[:port]`, or `http://` for a loopback host, lowercased and without a trailing
/// slash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Origin(String);

impl Origin {
    /// Parses what a person typed or a variable holds.
    ///
    /// # Errors
    ///
    /// `InvalidArgument` for anything but an origin, an origin followed by `/`, or plain HTTP to a
    /// host other than this machine.
    pub(crate) fn parse(value: &str) -> Result<Origin, Error> {
        let refuse = |problem: &str| {
            Error::invalid_argument(format!("{value} is not a server address: {problem}"))
                .with_details(ErrorDetails { value: Some(value.to_string()), ..Default::default() })
        };
        let uri: Uri = value.trim().parse().map_err(|_| refuse("it is not a URL"))?;
        let scheme = uri.scheme_str().map(str::to_ascii_lowercase);
        let authority = uri.authority().ok_or_else(|| refuse("it names no host"))?;
        if authority.as_str().contains('@') {
            return Err(refuse("it contains a user name"));
        }
        if !matches!(uri.path(), "" | "/") || uri.query().is_some() {
            return Err(refuse("give only the scheme and host, such as https://pkg.example.com"));
        }
        let host = authority.host().to_ascii_lowercase();
        match scheme.as_deref() {
            Some("https") => {}
            Some("http") if is_loopback(&host) => {}
            Some("http") => {
                return Err(refuse("a server needs HTTPS unless it runs on this machine"));
            }
            _ => return Err(refuse("use an https:// address")),
        }
        let port = authority.port_u16().map(|port| format!(":{port}")).unwrap_or_default();
        Ok(Origin(format!("{}://{host}{port}", scheme.unwrap_or_default())))
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }

    /// The absolute URL of `path` on this origin, such as `/api/server`.
    pub(crate) fn url(&self, path: &str) -> String {
        format!("{}{path}", self.0)
    }
}

impl fmt::Display for Origin {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_are_lowercased_and_lose_a_trailing_slash() {
        let origin = Origin::parse("HTTPS://Pkg.Example.com/").unwrap();
        assert_eq!(origin.as_str(), "https://pkg.example.com");
        assert_eq!(
            Origin::parse("https://pkg.example.com:8443").unwrap().url("/api/server"),
            "https://pkg.example.com:8443/api/server"
        );
    }

    #[test]
    fn plain_http_is_only_for_this_machine() {
        for local in ["http://localhost:8787", "http://127.0.0.1:3000", "http://[::1]:3000"] {
            assert!(Origin::parse(local).is_ok(), "{local}");
        }
        assert!(Origin::parse("http://pkg.example.com").is_err());
        assert!(Origin::parse("ftp://pkg.example.com").is_err());
    }

    #[test]
    fn anything_beyond_the_origin_is_refused() {
        for value in [
            "https://pkg.example.com/api",
            "https://pkg.example.com/?x=1",
            "https://mark@pkg.example.com",
            "pkg.example.com",
            "",
        ] {
            assert!(Origin::parse(value).is_err(), "{value}");
        }
    }
}
