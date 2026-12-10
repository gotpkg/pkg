//! Typed adapters for Apple's signing tools: `codesign`, which reads a bundle's certificate and
//! entitlements, signs, and verifies, and `security`, which lists the Keychain's signing
//! identities. They run like a build's tools: the child environment, an explicit working
//! directory, stdin closed, and a failure as `BuildFailed`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use sha1::{Digest, Sha1};

use super::receipt::SigningIdentity;
use crate::server::ipa::hex;
use crate::server::publish::xcode::Tools;
use crate::{Error, ErrorDetails, Progress, Recovery};

/// `codesign` and `security`, found on the child environment's `PATH`.
pub(super) struct Signing<'a> {
    tools: Tools<'a>,
    codesign: PathBuf,
    security: PathBuf,
}

impl<'a> Signing<'a> {
    /// # Errors
    ///
    /// `PreconditionFailed` when either tool is missing.
    pub(super) fn find(tools: Tools<'a>) -> Result<Signing<'a>, Error> {
        let missing = |name: &str| {
            Error::precondition(format!("{name} is not on PATH; re-signing needs macOS's {name}"))
                .with_details(ErrorDetails { command: Some(name.into()), ..Default::default() })
        };
        let codesign = tools.find("codesign").ok_or_else(|| missing("codesign"))?;
        let security = tools.find("security").ok_or_else(|| missing("security"))?;
        Ok(Signing { tools, codesign, security })
    }

    /// The Keychain identity whose certificate signed `app`.
    ///
    /// # Errors
    ///
    /// `PreconditionFailed` when the Keychain has no identity with that certificate;
    /// `BuildFailed` when a tool fails.
    pub(super) fn identity_of(&self, app: &Path, work: &Path) -> Result<SigningIdentity, Error> {
        let prefix = work.join("certificate");
        let mut extract = OsString::from("--extract-certificates=");
        extract.push(&prefix);
        let arguments = [words(&["-d"]), vec![extract, app.into()]].concat();
        self.query(&self.codesign, &arguments, work)?;
        // codesign numbers the certificates from the signer's own, `<prefix>0`.
        let leaf = work.join("certificate0");
        let certificate = std::fs::read(&leaf).map_err(|_| {
            Error::precondition(format!("{} is not signed with a certificate", app.display()))
                .with_details(ErrorDetails { path: Some(app.to_path_buf()), ..Default::default() })
        })?;
        let hash = sha1(&certificate);
        self.keychain(work)?
            .into_iter()
            .find(|identity| identity.id.eq_ignore_ascii_case(&hash))
            .ok_or_else(|| {
                Error::precondition(format!(
                    "no signing identity in the Keychain has the certificate that signed {} \
                     (SHA-1 {})",
                    app.file_name().unwrap_or(app.as_os_str()).to_string_lossy(),
                    hash.to_uppercase()
                ))
                .with_details(ErrorDetails {
                    path: Some(app.to_path_buf()),
                    value: Some(hash.to_uppercase()),
                    ..Default::default()
                })
                .recover(Recovery::SigningIdentity)
            })
    }

    /// The Keychain identity `requested` names, as `codesign --sign` takes it: its SHA-1 hash, its
    /// name, or part of its name.
    ///
    /// # Errors
    ///
    /// `PreconditionFailed` when no identity matches; `InvalidArgument` when several do.
    pub(super) fn named(&self, requested: &str, work: &Path) -> Result<SigningIdentity, Error> {
        pick(&self.keychain(work)?, requested)
    }

    /// The valid code-signing identities in the Keychain.
    fn keychain(&self, work: &Path) -> Result<Vec<SigningIdentity>, Error> {
        let arguments = words(&["find-identity", "-v", "-p", "codesigning"]);
        Ok(identities(&self.query(&self.security, &arguments, work)?))
    }

    /// The entitlements `bundle` is signed with, as a property list; `None` when it has none.
    pub(super) fn entitlements(&self, bundle: &Path, work: &Path) -> Result<Option<String>, Error> {
        let arguments = [words(&["-d", "--entitlements", "-", "--xml"]), vec![bundle.into()]];
        let entitlements = self.query(&self.codesign, &arguments.concat(), work)?;
        Ok((!entitlements.trim().is_empty()).then_some(entitlements))
    }

    /// A tool's answer, read rather than shown; when it fails, its error keeps the output that
    /// nobody saw.
    fn query(&self, program: &Path, arguments: &[OsString], work: &Path) -> Result<String, Error> {
        self.tools.run(program, arguments, work, &mut |_| {}).map_err(|mut error| {
            error.details.output_streamed = false;
            error
        })
    }

    /// Signs `bundle` with `identity` and `entitlements`, replacing its signature.
    pub(super) fn sign(
        &self,
        identity: &str,
        bundle: &Path,
        entitlements: Option<&Path>,
        work: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<(), Error> {
        let mut arguments = words(&["--force", "--sign", identity]);
        if let Some(entitlements) = entitlements {
            arguments.extend(["--entitlements".into(), entitlements.into()]);
        }
        arguments.extend(words(&["--generate-entitlement-der", "--timestamp=none"]));
        arguments.push(bundle.into());
        self.tools.check(&self.codesign, &arguments, work, progress)
    }

    /// `codesign --verify --deep --strict` on the signed app.
    pub(super) fn verify(
        &self,
        app: &Path,
        work: &Path,
        progress: &mut dyn FnMut(Progress<'_>),
    ) -> Result<(), Error> {
        let arguments = [words(&["--verify", "--deep", "--strict"]), vec![app.into()]].concat();
        self.tools.check(&self.codesign, &arguments, work, progress)
    }
}

fn words(words: &[&str]) -> Vec<OsString> {
    words.iter().map(OsString::from).collect()
}

/// A certificate's SHA-1, by which the Keychain names its identity, in lowercase hexadecimal.
pub(super) fn sha1(certificate: &[u8]) -> String {
    hex(&Sha1::digest(certificate))
}

/// The identity among `identities` that `requested` names: by hash, by whole name, or by the one
/// name that contains it.
fn pick(identities: &[SigningIdentity], requested: &str) -> Result<SigningIdentity, Error> {
    let exact = identities
        .iter()
        .find(|identity| identity.id.eq_ignore_ascii_case(requested) || identity.name == requested);
    if let Some(identity) = exact {
        return Ok(identity.clone());
    }
    let mut matching: Vec<&SigningIdentity> =
        identities.iter().filter(|identity| identity.name.contains(requested)).collect();
    matching.dedup_by(|left, right| left.id == right.id);
    let details = ErrorDetails {
        argument: Some("identity".into()),
        value: Some(requested.into()),
        ..Default::default()
    };
    match matching.as_slice() {
        [identity] => Ok((*identity).clone()),
        [] => Err(Error::precondition(format!(
            "no signing identity in the Keychain matches `{requested}`"
        ))
        .with_details(details)
        .recover(Recovery::SigningIdentity)),
        several => {
            let names: Vec<String> = several
                .iter()
                .map(|identity| format!("{} ({})", identity.name, identity.id))
                .collect();
            Err(Error::invalid_argument(format!(
                "`{requested}` matches several signing identities: {}; name one by its SHA-1",
                names.join(", ")
            ))
            .with_details(details))
        }
    }
}

/// The identities `security find-identity -v` lists, each as `  1) <SHA-1> "<name>"`.
fn identities(listed: &str) -> Vec<SigningIdentity> {
    listed
        .lines()
        .filter_map(|line| {
            let (_, rest) = line.trim_start().split_once(") ")?;
            let (hash, name) = rest.split_once(' ')?;
            let name = name.trim().strip_prefix('"')?.strip_suffix('"')?;
            (hash.len() == 40 && hash.chars().all(|c| c.is_ascii_hexdigit()))
                .then(|| SigningIdentity { id: hash.to_string(), name: name.to_string() })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_keychains_identities_are_read_by_hash_and_name() {
        let listed = "  1) 0123456789ABCDEF0123456789ABCDEF01234567 \"Apple Distribution: Sam (ZYXWV98765)\"\n  \
                      2) F0D531C3D62B8F968C5B8A59FEF91679395C4421 \"Apple Development: Mark Example (ABCDE12345)\"\n     \
                      2 valid identities found\n";
        assert_eq!(
            identities(listed),
            [
                SigningIdentity {
                    id: "0123456789ABCDEF0123456789ABCDEF01234567".into(),
                    name: "Apple Distribution: Sam (ZYXWV98765)".into(),
                },
                SigningIdentity {
                    id: "F0D531C3D62B8F968C5B8A59FEF91679395C4421".into(),
                    name: "Apple Development: Mark Example (ABCDE12345)".into(),
                },
            ]
        );
        assert!(identities("     0 valid identities found\n").is_empty());
    }

    #[test]
    fn an_identity_is_named_by_hash_by_name_or_by_part_of_one_name() {
        let keychain = identities(
            "  1) 0123456789ABCDEF0123456789ABCDEF01234567 \"Apple Development: Sam (ZYXWV98765)\"\n  \
             2) F0D531C3D62B8F968C5B8A59FEF91679395C4421 \"Apple Development: Mark Example (ABCDE12345)\"\n",
        );
        let mark = &keychain[1];
        assert_eq!(&pick(&keychain, "f0d531c3d62b8f968c5b8a59fef91679395c4421").unwrap(), mark);
        assert_eq!(&pick(&keychain, &mark.name).unwrap(), mark);
        assert_eq!(&pick(&keychain, "Mark Example").unwrap(), mark);
        let several = pick(&keychain, "Apple Development").unwrap_err();
        assert_eq!(several.kind, crate::ErrorKind::InvalidArgument);
        let none = pick(&keychain, "Alex").unwrap_err();
        assert_eq!(none.kind, crate::ErrorKind::PreconditionFailed);
        assert_eq!(none.recovery, [Recovery::SigningIdentity]);
    }
}
