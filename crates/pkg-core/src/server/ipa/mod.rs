//! What an IPA really contains, read from its bytes rather than its name: the checks pkg makes on
//! every operating system before uploading.

mod asset_catalog;
mod cms;
#[cfg(test)]
#[expect(dead_code, reason = "shared with pkg's process tests, which build archives from it too")]
#[path = "../../../tests/support/ipa_fixture.rs"]
pub(crate) mod fixture;
mod icon;
mod macho;

use std::fs::File;
use std::io::{self, BufReader, Read, Seek};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use plist::{Dictionary, Value};
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::server::catalog::Compatibility;
use crate::server::version::Number;
use crate::{Error, ErrorDetails};

/// Bounds on what an archive may make pkg read: entries, and the size of each metadata file.
const MAX_ENTRIES: usize = 100_000;
const MAX_METADATA: u64 = 4 << 20;
/// A larger asset catalog is not searched for the icon; the loose icon files are used instead.
const MAX_ASSET_CATALOG: u64 = 128 << 20;

/// An IPA and what it says about itself.
#[derive(Clone, Debug)]
pub(crate) struct Ipa {
    pub path: PathBuf,
    pub size: u64,
    /// SHA-256 as 64 lowercase hexadecimal digits.
    pub sha256: String,
    pub app: App,
}

#[derive(Clone, Debug)]
pub(crate) struct App {
    pub name: String,
    pub bundle_id: String,
    pub version: Number,
    pub build: Number,
    pub team: String,
    pub compatibility: Compatibility,
    /// The app icon as a standard PNG, when the app has one pkg can read.
    pub icon: Option<Vec<u8>>,
}

impl App {
    /// Whether the app's entitlements use iCloud containers, whose data belongs to one iCloud
    /// environment.
    pub(crate) fn uses_icloud(&self) -> bool {
        !self.compatibility.icloud_containers.is_empty()
    }
}

/// Reads and checks the IPA at `path`, hashing it on the way.
///
/// # Errors
///
/// `NotFound` without a file there; `InvalidArgument` for an IPA the server would refuse, with the
/// server's problem code as `reason`.
pub(crate) fn inspect(path: &Path, now: SystemTime) -> Result<Ipa, Error> {
    let file = File::open(path).map_err(|error| {
        let error = if error.kind() == io::ErrorKind::NotFound {
            Error::not_found(format!("there is no IPA at {}", path.display()))
        } else {
            Error::precondition(format!("cannot read {}: {error}", path.display()))
        };
        error.with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
    })?;
    let mut reader = BufReader::new(file);
    let (size, sha256) = digest(&mut reader).map_err(|error| unreadable(path, &error))?;
    reader.rewind().map_err(|error| unreadable(path, &error))?;
    let app = read_app(reader, now).map_err(|(reason, problem)| {
        Error::invalid_argument(format!("{} cannot be published: {problem}", path.display()))
            .with_details(ErrorDetails {
                path: Some(path.to_path_buf()),
                reason: Some(reason.to_string()),
                ..Default::default()
            })
    })?;
    Ok(Ipa { path: path.to_path_buf(), size, sha256, app })
}

fn unreadable(path: &Path, error: &io::Error) -> Error {
    Error::precondition(format!("cannot read {}: {error}", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

/// The size and SHA-256 of everything `reader` holds.
pub(crate) fn digest(reader: &mut impl Read) -> io::Result<(u64, String)> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 16];
    let mut size = 0u64;
    loop {
        let count = match reader.read(&mut buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if count == 0 {
            return Ok((size, hex(&hasher.finalize())));
        }
        hasher.update(&buffer[..count]);
        size += count as u64;
    }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The DER certificates a provisioning profile lets sign, from its `DeveloperCertificates`; `None`
/// when the bytes are not a profile.
pub(crate) fn profile_certificates(profile: &[u8]) -> Option<Vec<Vec<u8>>> {
    let content = cms::signed_content(profile)?;
    let profile = Value::from_reader(io::Cursor::new(content)).ok()?.into_dictionary()?;
    let certificates = profile.get("DeveloperCertificates")?.as_array()?;
    certificates.iter().map(|certificate| certificate.as_data().map(<[u8]>::to_vec)).collect()
}

/// Whether an app bundle on disk, such as the one in an Xcode archive, is signed with iCloud
/// container entitlements.
pub(crate) fn bundle_uses_icloud(app: &Path) -> Result<bool, Error> {
    let failure = |problem: String| {
        Error::new(
            crate::ErrorKind::BuildFailed,
            format!("cannot read {}: {problem}", app.display()),
        )
        .with_details(ErrorDetails { path: Some(app.to_path_buf()), ..Default::default() })
    };
    let info =
        Value::from_file(app.join("Info.plist")).map_err(|error| failure(error.to_string()))?;
    let executable = info
        .as_dictionary()
        .and_then(|info| info.get("CFBundleExecutable"))
        .and_then(Value::as_string)
        .ok_or_else(|| failure("Info.plist names no executable".into()))?;
    let file = File::open(app.join(executable)).map_err(|error| failure(error.to_string()))?;
    let entitlements =
        match macho::signature(BufReader::new(file)).map_err(|error| failure(error.to_string()))? {
            macho::Signature::Signed(xml) if !xml.is_empty() => Value::from_reader_xml(&xml[..])
                .ok()
                .and_then(Value::into_dictionary)
                .ok_or_else(|| failure("its entitlements cannot be read".into()))?,
            _ => Dictionary::new(),
        };
    Ok(!compatibility(&entitlements).icloud_containers.is_empty())
}

/// Extracts the IPA's app into `directory`, for Apple's tools to verify, and returns its path.
/// The archive's entry paths were checked when it was inspected.
pub(crate) fn extract_app(ipa: &Ipa, directory: &Path) -> Result<PathBuf, Error> {
    let failure = |problem: String| {
        Error::precondition(format!(
            "cannot extract {} into {}: {problem}",
            ipa.path.display(),
            directory.display()
        ))
        .with_details(ErrorDetails { path: Some(directory.to_path_buf()), ..Default::default() })
    };
    if directory.exists() {
        std::fs::remove_dir_all(directory).map_err(|error| failure(error.to_string()))?;
    }
    std::fs::create_dir_all(directory).map_err(|error| failure(error.to_string()))?;
    let file = File::open(&ipa.path).map_err(|error| failure(error.to_string()))?;
    let mut archive =
        ZipArchive::new(BufReader::new(file)).map_err(|error| failure(error.to_string()))?;
    archive.extract(directory).map_err(|error| failure(error.to_string()))?;
    let names = entry_names(&archive).map_err(|(_, problem)| failure(problem))?;
    let app = app_directory(&names).map_err(|(_, problem)| failure(problem))?;
    Ok(directory.join(app.trim_end_matches('/')))
}

/// A refusal: the server's problem code and a sentence.
type Refusal = (&'static str, String);

fn entry_names<R: Read + Seek>(archive: &ZipArchive<R>) -> Result<Vec<String>, Refusal> {
    archive
        .file_names()
        .map(|name| name.map(|name| name.into_owned()))
        .collect::<Result<_, _>>()
        .map_err(|error| ("ipa.invalid", format!("an entry's name cannot be read ({error})")))
}

fn read_app(reader: impl Read + Seek, now: SystemTime) -> Result<App, Refusal> {
    let mut archive = ZipArchive::new(reader)
        .map_err(|error| ("ipa.invalid", format!("it is not a ZIP archive ({error})")))?;
    if archive.len() > MAX_ENTRIES {
        return Err(("ipa.too-many-entries", format!("it has more than {MAX_ENTRIES} entries")));
    }
    let names = entry_names(&archive)?;
    let app_directory = app_directory(&names)?;
    let entry = |name: &str| format!("{app_directory}{name}");

    let info = plist_entry(&mut archive, &entry("Info.plist"))?
        .ok_or_else(|| ("ipa.metadata-missing", "the app has no Info.plist".to_string()))?;
    let text = |key: &str| info.get(key).and_then(Value::as_string).map(str::to_string);
    let required = |key: &str| {
        text(key).ok_or_else(|| ("ipa.metadata-missing", format!("Info.plist has no {key}")))
    };
    let platforms = info.get("CFBundleSupportedPlatforms").and_then(Value::as_array);
    if platforms.is_some_and(|platforms| {
        platforms.iter().any(|platform| platform.as_string() == Some("iPhoneSimulator"))
    }) {
        return Err(("ipa.simulator-build", "it is built for the iOS Simulator".into()));
    }
    let bundle_id = required("CFBundleIdentifier")?;
    let number = |key: &str| {
        let value = required(key)?;
        Number::parse(&value).ok_or_else(|| {
            (
                "ipa.invalid",
                format!("{key} `{value}` is not one to three numbers separated by dots"),
            )
        })
    };
    let version = number("CFBundleShortVersionString")?;
    let build = number("CFBundleVersion")?;
    required("MinimumOSVersion")?;
    let executable = required("CFBundleExecutable")?;
    let name =
        text("CFBundleDisplayName").or_else(|| text("CFBundleName")).unwrap_or(executable.clone());

    let profile_bytes =
        bounded(&mut archive, &entry("embedded.mobileprovision"))?.ok_or_else(|| {
            ("ipa.profile-missing", "the app has no embedded provisioning profile".into())
        })?;
    let profile = cms::signed_content(&profile_bytes)
        .and_then(|content| Value::from_reader(io::Cursor::new(content)).ok())
        .and_then(Value::into_dictionary)
        .ok_or_else(|| ("ipa.invalid", "its provisioning profile cannot be read".to_string()))?;
    let team = profile_team(&profile, now)?;

    if !names.iter().any(|name| *name == entry("_CodeSignature/CodeResources")) {
        return Err(("ipa.not-signed", "the app is not signed".into()));
    }
    let executable_entry = archive
        .by_name(&entry(&executable))
        .map_err(|_| ("ipa.metadata-missing", format!("the app has no executable {executable}")))?;
    let entitlements = match macho::signature(executable_entry)
        .map_err(|error| ("ipa.invalid", error.to_string()))?
    {
        macho::Signature::Unsigned => {
            return Err(("ipa.not-signed", "the app's executable is not signed".into()));
        }
        macho::Signature::Signed(xml) if xml.is_empty() => Dictionary::new(),
        macho::Signature::Signed(xml) => Value::from_reader_xml(&xml[..])
            .ok()
            .and_then(Value::into_dictionary)
            .ok_or_else(|| ("ipa.invalid", "the app's entitlements cannot be read".to_string()))?,
    };
    if let Some(signed) =
        entitlements.get("com.apple.developer.team-identifier").and_then(Value::as_string)
        && signed != team
    {
        return Err((
            "ipa.team-mismatch",
            format!("it is signed for team {signed}, but its profile belongs to {team}"),
        ));
    }
    let icon = largest_icon(&mut archive, &names, &app_directory, &info);
    Ok(App {
        name,
        bundle_id,
        version,
        build,
        team,
        compatibility: compatibility(&entitlements),
        icon,
    })
}

/// `Payload/<name>.app/`: the one app the archive holds, after checking every entry's path.
fn app_directory(names: &[String]) -> Result<String, Refusal> {
    let mut apps: Vec<&str> = Vec::new();
    for name in names {
        let unsafe_path = name.starts_with('/')
            || name.contains('\\')
            || name.contains('\0')
            || name.split('/').any(|part| part == ".." || part == ".")
            || name.chars().nth(1) == Some(':');
        if unsafe_path {
            return Err(("ipa.unsafe-entry", format!("it has an unsafe entry `{name}`")));
        }
        let mut parts = name.split('/');
        if parts.next() != Some("Payload") {
            continue;
        }
        if let Some(app) = parts.next().filter(|part| part.ends_with(".app") && part.len() > 4)
            && !apps.contains(&app)
        {
            apps.push(app);
        }
    }
    match apps.as_slice() {
        [app] => Ok(format!("Payload/{app}/")),
        [] => Err(("ipa.invalid", "it has no app in Payload/".into())),
        _ => Err(("ipa.invalid", "it has more than one app in Payload/".into())),
    }
}

/// An entry's bytes, refusing one larger than metadata can be.
fn bounded(
    archive: &mut ZipArchive<impl Read + Seek>,
    name: &str,
) -> Result<Option<Vec<u8>>, Refusal> {
    let Ok(entry) = archive.by_name(name) else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    entry
        .take(MAX_METADATA + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| ("ipa.invalid", format!("{name} cannot be read: {error}")))?;
    if bytes.len() as u64 > MAX_METADATA {
        return Err((
            "ipa.metadata-too-large",
            format!("{name} is larger than {MAX_METADATA} bytes"),
        ));
    }
    Ok(Some(bytes))
}

fn plist_entry(
    archive: &mut ZipArchive<impl Read + Seek>,
    name: &str,
) -> Result<Option<Dictionary>, Refusal> {
    let Some(bytes) = bounded(archive, name)? else {
        return Ok(None);
    };
    Value::from_reader(io::Cursor::new(bytes))
        .ok()
        .and_then(Value::into_dictionary)
        .map(Some)
        .ok_or_else(|| ("ipa.invalid", format!("{name} is not a property list")))
}

/// The team a development or ad hoc profile that has not expired belongs to.
fn profile_team(profile: &Dictionary, now: SystemTime) -> Result<String, Refusal> {
    let team = profile
        .get("TeamIdentifier")
        .and_then(Value::as_array)
        .and_then(|teams| teams.first())
        .and_then(Value::as_string)
        .ok_or_else(|| ("ipa.invalid", "its provisioning profile names no team".to_string()))?
        .to_string();
    let expires = profile
        .get("ExpirationDate")
        .and_then(Value::as_date)
        .ok_or_else(|| ("ipa.invalid", "its provisioning profile has no expiry".to_string()))?;
    if SystemTime::from(expires) <= now {
        return Err((
            "ipa.profile-expired",
            format!("its provisioning profile expired at {}", expires.to_xml_format()),
        ));
    }
    // Development and ad hoc profiles list the devices they cover; App Store and enterprise
    // profiles do not, and cannot install on a registered device this way.
    if profile.get("ProvisionedDevices").and_then(Value::as_array).is_none() {
        return Err((
            "ipa.invalid",
            "its provisioning profile lists no devices, so it is not a development or ad hoc \
             profile"
                .into(),
        ));
    }
    Ok(team)
}

/// The entitlements whose change between builds can cut an installed copy off from its data.
fn compatibility(entitlements: &Dictionary) -> Compatibility {
    let strings = |key: &str| -> Vec<String> {
        match entitlements.get(key) {
            Some(Value::Array(values)) => {
                values.iter().filter_map(Value::as_string).map(str::to_string).collect()
            }
            Some(Value::String(value)) => vec![value.clone()],
            _ => Vec::new(),
        }
    };
    let single = |key: &str| strings(key).into_iter().next();
    Compatibility {
        icloud_containers: strings("com.apple.developer.icloud-container-identifiers"),
        icloud_environment: single("com.apple.developer.icloud-container-environment"),
        aps_environment: single("aps-environment"),
        app_groups: strings("com.apple.security.application-groups"),
        keychain_access_groups: strings("keychain-access-groups"),
        associated_domains: strings("com.apple.developer.associated-domains"),
    }
}

/// The widest app icon, as a standard PNG: the asset catalog's full-size rendition when it can be
/// read, else the widest of `CFBundleIcons`' primary icon files.
fn largest_icon(
    archive: &mut ZipArchive<impl Read + Seek>,
    names: &[String],
    app_directory: &str,
    info: &Dictionary,
) -> Option<Vec<u8>> {
    let primary = info
        .get("CFBundleIcons")
        .and_then(Value::as_dictionary)
        .and_then(|icons| icons.get("CFBundlePrimaryIcon"))
        .and_then(Value::as_dictionary);
    let icon_name =
        primary.and_then(|primary| primary.get("CFBundleIconName")).and_then(Value::as_string);
    let catalog_icon = icon_name.and_then(|icon_name| {
        let catalog = archive.by_name(&format!("{app_directory}Assets.car")).ok()?;
        let mut bytes = Vec::new();
        catalog.take(MAX_ASSET_CATALOG + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MAX_ASSET_CATALOG {
            return None;
        }
        asset_catalog::icon(&bytes, icon_name)
    });
    let bases: Vec<String> = primary
        .and_then(|primary| primary.get("CFBundleIconFiles"))
        .and_then(Value::as_array)
        .map(|files| files.iter().filter_map(Value::as_string).map(str::to_string).collect())
        .unwrap_or_default();
    let candidates: Vec<&String> = names
        .iter()
        .filter(|name| {
            name.strip_prefix(app_directory).is_some_and(|file| {
                !file.contains('/')
                    && file.ends_with(".png")
                    && bases.iter().any(|base| file.starts_with(base.as_str()))
            })
        })
        .collect();
    candidates
        .into_iter()
        .filter_map(|name| bounded(archive, name).ok().flatten())
        .filter_map(|bytes| icon::standard_png(&bytes))
        .chain(catalog_icon)
        .max_by_key(|png| icon::width(png).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::fixture::IpaFixture;
    use super::*;

    fn inspect_fixture(fixture: &IpaFixture) -> Result<Ipa, Error> {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("Boxie.ipa");
        fixture.write(&path);
        inspect(&path, SystemTime::now())
    }

    fn refusal(fixture: &IpaFixture) -> String {
        let error = inspect_fixture(fixture).unwrap_err();
        error.details.reason.clone().unwrap_or_else(|| panic!("no reason: {error}"))
    }

    #[test]
    fn reads_what_the_app_says_about_itself() {
        let fixture = IpaFixture::new("1796751000").icloud(Some("Development"));
        let ipa = inspect_fixture(&fixture).unwrap();
        assert_eq!(ipa.size, fixture.bytes().len() as u64);
        assert_eq!(ipa.sha256, hex(&Sha256::digest(fixture.bytes())));
        assert_eq!(ipa.app.bundle_id, "com.example.boxie");
        assert_eq!(ipa.app.name, "Boxie");
        assert_eq!(ipa.app.version.to_string(), "1.2");
        assert_eq!(ipa.app.build.to_string(), "1796751000");
        assert_eq!(ipa.app.team, "ABCDE12345");
        assert!(ipa.app.uses_icloud());
        assert_eq!(ipa.app.compatibility.icloud_environment.as_deref(), Some("Development"));
        assert_eq!(ipa.app.compatibility.icloud_containers, ["iCloud.com.example.boxie"]);
        let icon = ipa.app.icon.unwrap();
        assert_eq!(icon::standard_png(&icon).as_ref(), Some(&icon));
    }

    #[test]
    fn ad_hoc_profiles_are_accepted_and_app_store_profiles_refused() {
        let ad_hoc = IpaFixture { development: false, ..IpaFixture::new("2") };
        assert!(inspect_fixture(&ad_hoc).is_ok());
        let app_store = IpaFixture { devices: Vec::new(), ..ad_hoc };
        assert_eq!(refusal(&app_store), "ipa.invalid");
    }

    #[test]
    fn builds_the_server_would_refuse_are_refused_with_its_reason() {
        let base = IpaFixture::new("2");
        let cases = [
            (IpaFixture { simulator: true, ..base.clone() }, "ipa.simulator-build"),
            (IpaFixture { profile: false, ..base.clone() }, "ipa.profile-missing"),
            (IpaFixture { signed: false, ..base.clone() }, "ipa.not-signed"),
            (
                IpaFixture { expires: SystemTime::now() - Duration::from_secs(60), ..base.clone() },
                "ipa.profile-expired",
            ),
            (
                IpaFixture {
                    extra: vec![("Payload/../../evil".into(), Vec::new())],
                    ..base.clone()
                },
                "ipa.unsafe-entry",
            ),
            (
                IpaFixture {
                    extra: vec![("Payload/Other.app/Info.plist".into(), Vec::new())],
                    ..base.clone()
                },
                "ipa.invalid",
            ),
            (IpaFixture { build: "build 7".into(), ..base.clone() }, "ipa.invalid"),
        ];
        for (fixture, reason) in cases {
            assert_eq!(refusal(&fixture), reason);
        }
    }

    #[test]
    fn a_different_team_in_the_signature_than_the_profile_is_refused() {
        let mut fixture = IpaFixture::new("2");
        fixture.entitlements.push((
            "com.apple.developer.team-identifier".into(),
            Value::String("ZYXWV98765".into()),
        ));
        assert_eq!(refusal(&fixture), "ipa.team-mismatch");
    }

    #[test]
    fn oversized_metadata_is_refused_without_reading_it_all() {
        let mut fixture = IpaFixture::new("2");
        fixture.profile = false;
        fixture.extra.push((
            "Payload/Boxie.app/embedded.mobileprovision".into(),
            vec![0; usize::try_from(MAX_METADATA).unwrap() + 1],
        ));
        assert_eq!(refusal(&fixture), "ipa.metadata-too-large");
    }

    #[test]
    fn something_that_is_not_an_ipa_is_refused() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.ipa");
        std::fs::write(&path, "not a zip").unwrap();
        let error = inspect(&path, SystemTime::now()).unwrap_err();
        assert_eq!(error.details.reason.as_deref(), Some("ipa.invalid"));
        let missing =
            inspect(&directory.path().join("missing.ipa"), SystemTime::now()).unwrap_err();
        assert_eq!(missing.kind, crate::ErrorKind::NotFound);
    }
}
