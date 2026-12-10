//! The bundles an unpacked IPA holds that re-signing signs: the app in `Payload/`, and the app
//! extensions in its `PlugIns` and `Extensions` folders.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use plist::Value;

use crate::{Error, ErrorDetails};

/// A signed bundle and its bundle identifier.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Bundle {
    pub path: PathBuf,
    pub bundle_id: String,
}

impl Bundle {
    /// Its file name, such as `BoxieWidget.appex`.
    pub(super) fn file_name(&self) -> String {
        self.path.file_name().unwrap_or(self.path.as_os_str()).to_string_lossy().into_owned()
    }
}

#[derive(Debug)]
pub(super) struct Bundles {
    pub app: Bundle,
    /// In name order, `PlugIns` before `Extensions`.
    pub extensions: Vec<Bundle>,
}

impl Bundles {
    /// Every bundle identifier, the app's first.
    pub(super) fn bundle_ids(&self) -> Vec<String> {
        std::iter::once(&self.app)
            .chain(&self.extensions)
            .map(|bundle| bundle.bundle_id.clone())
            .collect()
    }
}

/// The app and its extensions under `unpacked`, where an IPA was unpacked.
pub(super) fn find(unpacked: &Path) -> Result<Bundles, Error> {
    let payload = unpacked.join("Payload");
    let apps = children(&payload, "app")?;
    let [app] = apps.as_slice() else {
        return Err(refusal(&payload, "it does not hold exactly one app".into()));
    };
    let mut extensions = Vec::new();
    for folder in ["PlugIns", "Extensions"] {
        let directory = app.join(folder);
        if std::fs::symlink_metadata(&directory).is_ok() {
            for extension in children(&directory, "appex")? {
                extensions.push(bundle(extension)?);
            }
        }
    }
    Ok(Bundles { app: bundle(app.clone())?, extensions })
}

/// The bundles in `directory` with `extension`, in name order. Neither the directory nor a bundle
/// may be a symbolic link, so signing writes only inside the unpacked IPA.
fn children(directory: &Path, extension: &str) -> Result<Vec<PathBuf>, Error> {
    refuse_link(directory)?;
    let entries = std::fs::read_dir(directory)
        .map_err(|error| refusal(directory, format!("it cannot be read ({error})")))?;
    let mut found = Vec::new();
    for path in entries.filter_map(Result::ok).map(|entry| entry.path()) {
        if path.extension() == Some(OsStr::new(extension)) {
            refuse_link(&path)?;
            if path.is_dir() {
                found.push(path);
            }
        }
    }
    found.sort();
    Ok(found)
}

fn refuse_link(path: &Path) -> Result<(), Error> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_symlink() => Err(refusal(path, "it is a symbolic link".into())),
        _ => Ok(()),
    }
}

fn bundle(path: PathBuf) -> Result<Bundle, Error> {
    let info = path.join("Info.plist");
    let bundle_id = Value::from_file(&info)
        .ok()
        .and_then(Value::into_dictionary)
        .and_then(|info| {
            info.get("CFBundleIdentifier").and_then(Value::as_string).map(str::to_string)
        })
        .ok_or_else(|| refusal(&info, "it names no CFBundleIdentifier".into()))?;
    Ok(Bundle { path, bundle_id })
}

fn refusal(path: &Path, problem: String) -> Error {
    Error::precondition(format!("{} cannot be re-signed: {problem}", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle_at(path: &Path, bundle_id: &str) {
        std::fs::create_dir_all(path).unwrap();
        let mut info = plist::Dictionary::new();
        info.insert("CFBundleIdentifier".into(), Value::String(bundle_id.into()));
        Value::Dictionary(info).to_file_binary(path.join("Info.plist")).unwrap();
    }

    #[test]
    fn finds_the_app_and_its_extensions_in_both_folders() {
        let unpacked = tempfile::tempdir().unwrap();
        let app = unpacked.path().join("Payload/Boxie.app");
        bundle_at(&app, "com.example.boxie");
        bundle_at(&app.join("PlugIns/Widget.appex"), "com.example.boxie.widget");
        bundle_at(&app.join("Extensions/Share.appex"), "com.example.boxie.share");
        std::fs::create_dir_all(app.join("PlugIns/Resources")).unwrap();
        let bundles = find(unpacked.path()).unwrap();
        assert_eq!(bundles.app.path, app);
        assert_eq!(
            bundles.bundle_ids(),
            ["com.example.boxie", "com.example.boxie.widget", "com.example.boxie.share"]
        );
        assert_eq!(bundles.extensions[0].file_name(), "Widget.appex");
    }

    #[cfg(unix)]
    #[test]
    fn bundles_and_their_folders_may_not_be_links() {
        let unpacked = tempfile::tempdir().unwrap();
        let app = unpacked.path().join("Payload/Boxie.app");
        bundle_at(&app, "com.example.boxie");
        let outside = tempfile::tempdir().unwrap();
        bundle_at(&outside.path().join("Widget.appex"), "com.example.boxie.widget");
        std::fs::create_dir_all(app.join("PlugIns")).unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("Widget.appex"),
            app.join("PlugIns/Widget.appex"),
        )
        .unwrap();
        assert!(find(unpacked.path()).unwrap_err().message.contains("symbolic link"));
        std::fs::remove_dir_all(app.join("PlugIns")).unwrap();
        std::os::unix::fs::symlink(outside.path(), app.join("PlugIns")).unwrap();
        assert!(find(unpacked.path()).unwrap_err().message.contains("symbolic link"));
    }
}
