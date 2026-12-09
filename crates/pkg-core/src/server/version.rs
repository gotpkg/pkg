//! App versions and build numbers as the server writes them, and the automatic build number.

use std::fmt;

/// One to three dot-separated non-negative integers, such as `1.2` or `1796751000`. The server
/// compares them part by part as numbers, missing parts counting as zero.
#[derive(Clone, Debug)]
pub(crate) struct Number {
    text: String,
    major: u64,
}

impl Number {
    pub(crate) fn parse(text: &str) -> Option<Number> {
        let pieces: Vec<&str> = text.split('.').collect();
        if pieces.len() > 3 {
            return None;
        }
        let mut parts = Vec::with_capacity(pieces.len());
        for piece in pieces {
            if piece.is_empty()
                || piece.len() > 15
                || !piece.bytes().all(|byte| byte.is_ascii_digit())
            {
                return None;
            }
            parts.push(piece.parse::<u64>().ok()?);
        }
        Some(Number { text: text.to_string(), major: parts[0] })
    }

    /// The first part: the whole number for a build number such as `1796751000`.
    pub(crate) fn major(&self) -> u64 {
        self.major
    }
}

impl fmt::Display for Number {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.text)
    }
}

/// The build number a build from Xcode gets: the current Unix time in seconds, or one more than
/// the newest published build's first part when that is larger, so the server build is newer than
/// every earlier one whatever this machine's clock says.
pub(crate) fn automatic_build(now_seconds: u64, newest_build: Option<&Number>) -> u64 {
    let after_newest = newest_build.map_or(0, |build| build.major().saturating_add(1));
    now_seconds.max(after_newest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn number(text: &str) -> Number {
        Number::parse(text).unwrap()
    }

    #[test]
    fn numbers_have_one_to_three_numeric_parts() {
        assert_eq!(number("1.10.3").to_string(), "1.10.3");
        assert_eq!(number("1796751000").major(), 1_796_751_000);
        for text in ["", "1..2", "1.2.3.4", "v1", "1.-2", "1.2 ", "1234567890123456"] {
            assert!(Number::parse(text).is_none(), "{text}");
        }
    }

    #[test]
    fn the_automatic_build_is_now_unless_the_server_is_ahead_of_the_clock() {
        assert_eq!(automatic_build(1_796_751_000, None), 1_796_751_000);
        assert_eq!(automatic_build(1_796_751_000, Some(&number("1"))), 1_796_751_000);
        assert_eq!(automatic_build(1_796_751_000, Some(&number("1796751000"))), 1_796_751_001);
        assert_eq!(automatic_build(1_796_751_000, Some(&number("9000000000.4"))), 9_000_000_001);
    }
}
