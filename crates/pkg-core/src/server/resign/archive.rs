//! Unpacking an IPA into a directory and packing it again, keeping each file's Unix permissions and
//! each symbolic link, and refusing entries that would land outside the directory.

use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read};
use std::path::{Component, Path, PathBuf};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::{Error, ErrorDetails};

/// The most entries an IPA may have, as publishing allows.
const MAX_ENTRIES: usize = 100_000;
/// The longest symbolic link target pkg reads.
const MAX_LINK: u64 = 4096;
/// The most an IPA may unpack to: four times the server's largest upload (4 GiB), well above
/// what an app compresses to, so an archive built to expand cannot fill the disk.
const MAX_UNPACKED: u64 = 16 << 30;

/// Unpacks `ipa` into `directory`. Symbolic links are made last, so no file is written through
/// one, and only when they point down into their own directory, so no chain of them leads out.
pub(super) fn unpack(ipa: &Path, directory: &Path) -> Result<(), Error> {
    unpack_within(ipa, directory, MAX_UNPACKED)
}

fn unpack_within(ipa: &Path, directory: &Path, limit: u64) -> Result<(), Error> {
    let failure = |problem: String| refusal(ipa, problem);
    let file = File::open(ipa).map_err(|error| failure(error.to_string()))?;
    let mut archive =
        ZipArchive::new(BufReader::new(file)).map_err(|error| failure(error.to_string()))?;
    if archive.len() > MAX_ENTRIES {
        return Err(failure(format!("it has more than {MAX_ENTRIES} entries")));
    }
    let mut links = Vec::new();
    let mut remaining = limit;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| failure(error.to_string()))?;
        let name = entry.name().map_err(|error| failure(error.to_string()))?.into_owned();
        let relative =
            safe_path(&name).ok_or_else(|| failure(format!("it has an unsafe entry `{name}`")))?;
        let path = directory.join(&relative);
        if entry.is_symlink() {
            let mut target = String::new();
            (&mut entry)
                .take(MAX_LINK)
                .read_to_string(&mut target)
                .map_err(|error| failure(format!("{name} cannot be read: {error}")))?;
            if !downward(&target) {
                return Err(failure(format!("its link `{name}` points outside: `{target}`")));
            }
            links.push((relative, target));
        } else if entry.is_dir() {
            std::fs::create_dir_all(&path).map_err(|error| unwritable(&path, &error))?;
        } else {
            let mode = entry_mode(entry.unix_mode(), 0o644);
            let written = write_file(&mut (&mut entry).take(remaining + 1), &path, mode)?;
            remaining = remaining
                .checked_sub(written)
                .ok_or_else(|| failure(format!("it unpacks to more than {limit} bytes")))?;
        }
    }
    for (relative, target) in links {
        link(&target, &directory.join(&relative))?;
    }
    Ok(())
}

/// Writes `bytes` to `path` as a regular file, refusing to follow a symbolic link there.
pub(super) fn write_regular(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    if std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_symlink()) {
        return Err(Error::precondition(format!(
            "{} cannot be re-signed: it is a symbolic link",
            path.display()
        ))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() }));
    }
    std::fs::write(path, bytes).map_err(|error| unwritable(path, &error))
}

/// Packs everything in `directory` into a new IPA at `ipa`, in name order.
pub(super) fn pack(directory: &Path, ipa: &Path) -> Result<(), Error> {
    let file = File::create(ipa).map_err(|error| unwritable(ipa, &error))?;
    let mut writer = ZipWriter::new(BufWriter::new(file));
    add_tree(&mut writer, directory, Path::new(""))?;
    let mut finished =
        writer.finish().map_err(|error| unwritable(ipa, &io::Error::other(error)))?;
    io::Write::flush(&mut finished).map_err(|error| unwritable(ipa, &error))
}

fn add_tree(
    writer: &mut ZipWriter<BufWriter<File>>,
    root: &Path,
    relative: &Path,
) -> Result<(), Error> {
    let directory = root.join(relative);
    let unreadable = |error: io::Error| unwritable(&directory, &error);
    let mut children: Vec<_> = std::fs::read_dir(&directory)
        .map_err(unreadable)?
        .collect::<Result<_, _>>()
        .map_err(unreadable)?;
    children.sort_by_key(std::fs::DirEntry::file_name);
    for child in children {
        let path = child.path();
        let name = relative.join(child.file_name());
        let entry = entry_name(&name, &path)?;
        let metadata =
            std::fs::symlink_metadata(&path).map_err(|error| unwritable(&path, &error))?;
        let zipped = |error: zip::result::ZipError| unwritable(&path, &io::Error::other(error));
        if metadata.is_symlink() {
            let target = std::fs::read_link(&path).map_err(|error| unwritable(&path, &error))?;
            let target = target.to_str().ok_or_else(|| not_utf8(&path))?.to_string();
            writer.add_symlink(entry, target, SimpleFileOptions::default()).map_err(zipped)?;
        } else if metadata.is_dir() {
            let options = SimpleFileOptions::default().unix_permissions(mode(&metadata, 0o755));
            writer.add_directory(format!("{entry}/"), options).map_err(zipped)?;
            add_tree(writer, root, &name)?;
        } else {
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .unix_permissions(mode(&metadata, 0o644))
                .large_file(metadata.len() >= u64::from(u32::MAX));
            writer.start_file(entry, options).map_err(zipped)?;
            let mut file = File::open(&path).map_err(|error| unwritable(&path, &error))?;
            io::copy(&mut file, writer).map_err(|error| unwritable(&path, &error))?;
        }
    }
    Ok(())
}

/// `name` as a relative path of plain components; `None` for one that could leave the directory.
fn safe_path(name: &str) -> Option<PathBuf> {
    let trimmed = name.strip_suffix('/').unwrap_or(name);
    let refused = trimmed.is_empty()
        || name.starts_with('/')
        || name.contains(['\\', '\0'])
        || name.chars().nth(1) == Some(':');
    if refused {
        return None;
    }
    let mut path = PathBuf::new();
    for part in trimmed.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        path.push(part);
    }
    Some(path)
}

/// Whether a link target stays below the link's own directory: relative, with no `..`. Apps
/// link frameworks' `Versions/Current` this way and need nothing else.
fn downward(target: &str) -> bool {
    !target.is_empty()
        && !target.contains(['\\', '\0'])
        && Path::new(target)
            .components()
            .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
}

/// Writes what `entry` holds to `path`, returning how many bytes that was.
fn write_file(entry: &mut impl Read, path: &Path, mode: u32) -> Result<u64, Error> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| unwritable(parent, &error))?;
    }
    let mut file = File::create(path).map_err(|error| unwritable(path, &error))?;
    let written = io::copy(entry, &mut file).map_err(|error| unwritable(path, &error))?;
    set_mode(path, mode)?;
    Ok(written)
}

/// The permission bits of a zip entry's Unix mode, or `fallback` when it has none.
fn entry_mode(unix_mode: Option<u32>, fallback: u32) -> u32 {
    unix_mode.map_or(fallback, |mode| mode & 0o777)
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) -> Result<(), Error> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .map_err(|error| unwritable(path, &error))
}

#[cfg(not(unix))]
fn set_mode(_path: &Path, _mode: u32) -> Result<(), Error> {
    Ok(())
}

#[cfg(unix)]
fn mode(metadata: &std::fs::Metadata, _fallback: u32) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode() & 0o777
}

#[cfg(not(unix))]
fn mode(_metadata: &std::fs::Metadata, fallback: u32) -> u32 {
    fallback
}

#[cfg(unix)]
fn link(target: &str, path: &Path) -> Result<(), Error> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| unwritable(parent, &error))?;
    }
    std::os::unix::fs::symlink(target, path).map_err(|error| unwritable(path, &error))
}

#[cfg(not(unix))]
fn link(_target: &str, path: &Path) -> Result<(), Error> {
    Err(unwritable(path, &io::Error::other("symbolic links need a Unix system")))
}

/// The entry name of `relative`: its components joined with `/`.
fn entry_name(relative: &Path, path: &Path) -> Result<String, Error> {
    let parts: Option<Vec<&str>> =
        relative.components().map(|component| component.as_os_str().to_str()).collect();
    parts.map(|parts| parts.join("/")).ok_or_else(|| not_utf8(path))
}

fn refusal(ipa: &Path, problem: String) -> Error {
    Error::precondition(format!("{} cannot be re-signed: {problem}", ipa.display()))
        .with_details(ErrorDetails { path: Some(ipa.to_path_buf()), ..Default::default() })
}

fn not_utf8(path: &Path) -> Error {
    Error::precondition(format!("{} is not named in UTF-8, so pkg cannot pack it", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

pub(super) fn unwritable(path: &Path, error: &io::Error) -> Error {
    Error::precondition(format!("cannot write {}: {error}", path.display()))
        .with_details(ErrorDetails { path: Some(path.to_path_buf()), ..Default::default() })
}

#[cfg(all(test, unix))]
mod tests {
    use std::io::Write;
    use std::os::unix::fs::{PermissionsExt, symlink};

    use super::*;

    fn write(path: &Path, bytes: &[u8], mode: u32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    fn mode_of(path: &Path) -> u32 {
        std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o7777
    }

    #[test]
    fn packing_and_unpacking_keeps_contents_permissions_and_links() {
        let work = tempfile::tempdir().unwrap();
        let original = work.path().join("original");
        let app = original.join("Payload/Boxie.app");
        write(&app.join("Info.plist"), b"info", 0o644);
        write(&app.join("Boxie"), b"\xcf\xfa\xed\xfe executable", 0o755);
        let framework = app.join("Frameworks/Kit.framework");
        write(&framework.join("Versions/A/Kit"), b"library", 0o755);
        symlink("A", framework.join("Versions/Current")).unwrap();
        symlink("Versions/Current/Kit", framework.join("Kit")).unwrap();

        let ipa = work.path().join("Boxie.ipa");
        pack(&original, &ipa).unwrap();
        let unpacked = work.path().join("unpacked");
        unpack(&ipa, &unpacked).unwrap();

        let app = unpacked.join("Payload/Boxie.app");
        assert_eq!(std::fs::read(app.join("Boxie")).unwrap(), b"\xcf\xfa\xed\xfe executable");
        assert_eq!(mode_of(&app.join("Boxie")), 0o755);
        assert_eq!(mode_of(&app.join("Info.plist")), 0o644);
        let framework = app.join("Frameworks/Kit.framework");
        assert_eq!(
            std::fs::read_link(framework.join("Kit")).unwrap(),
            Path::new("Versions/Current/Kit")
        );
        assert_eq!(std::fs::read(framework.join("Kit")).unwrap(), b"library");

        let again = work.path().join("again.ipa");
        pack(&unpacked, &again).unwrap();
        assert_eq!(std::fs::read(&again).unwrap(), std::fs::read(&ipa).unwrap());
    }

    fn ipa_with(entries: &[(&str, Option<&str>)]) -> (tempfile::TempDir, PathBuf) {
        let work = tempfile::tempdir().unwrap();
        let path = work.path().join("bad.ipa");
        let mut writer = ZipWriter::new(File::create(&path).unwrap());
        for (name, link_target) in entries {
            match link_target {
                Some(target) => writer.add_symlink(*name, *target, SimpleFileOptions::default()),
                None => writer
                    .start_file(*name, SimpleFileOptions::default())
                    .and_then(|()| Ok(writer.write_all(b"x")?)),
            }
            .unwrap();
        }
        writer.finish().unwrap();
        (work, path)
    }

    #[test]
    fn entries_that_would_land_outside_the_directory_are_refused() {
        for name in ["../evil", "/etc/evil", "Payload/../../evil", "Payload\\..\\evil", "C:/evil"] {
            let (work, ipa) = ipa_with(&[(name, None)]);
            let target = work.path().join("unpacked/inner");
            let error = unpack(&ipa, &target).unwrap_err();
            assert!(error.message.contains("unsafe entry"), "{name}: {error}");
            assert!(!work.path().join("evil").exists(), "{name}");
        }
    }

    #[test]
    fn links_that_point_up_or_to_an_absolute_path_are_refused() {
        for target in ["../../../outside", "/etc/passwd", "../Boxie.app/Info.plist", "a/../b"] {
            let (work, ipa) = ipa_with(&[("Payload/Boxie.app/link", Some(target))]);
            let error = unpack(&ipa, &work.path().join("unpacked")).unwrap_err();
            assert!(error.message.contains("points outside"), "{target}: {error}");
        }
        let (work, ipa) = ipa_with(&[("Payload/Boxie.app/link", Some("Resources/./Info.plist"))]);
        unpack(&ipa, &work.path().join("unpacked")).unwrap();
    }

    #[test]
    fn a_chain_of_links_cannot_lead_a_later_write_outside() {
        let (work, ipa) = ipa_with(&[
            ("Payload/up", Some("..")),
            ("Payload/Boxie.app/embedded.mobileprovision", Some("../up/../victim.txt")),
        ]);
        assert!(unpack(&ipa, &work.path().join("unpacked")).is_err());
        let (work, ipa) = ipa_with(&[
            ("Payload/x", Some("..")),
            ("Payload/out", Some("x/..")),
            ("Payload/out/planted", Some("x")),
        ]);
        let unpacked = work.path().join("unpacked");
        assert!(unpack(&ipa, &unpacked).is_err());
        assert!(std::fs::symlink_metadata(work.path().join("planted")).is_err());
    }

    #[test]
    fn a_file_cannot_be_written_through_a_link() {
        let (work, ipa) = ipa_with(&[
            ("Payload/Boxie.app/Resources", Some(".")),
            ("Payload/Boxie.app/Resources/file", None),
        ]);
        assert!(unpack(&ipa, &work.path().join("unpacked")).is_err());
    }

    #[test]
    fn an_archive_that_unpacks_to_more_than_the_limit_is_refused() {
        let (work, ipa) = ipa_with(&[("Payload/Boxie.app/a", None), ("Payload/Boxie.app/b", None)]);
        unpack_within(&ipa, &work.path().join("fits"), 2).unwrap();
        let error = unpack_within(&ipa, &work.path().join("too-big"), 1).unwrap_err();
        assert!(error.message.contains("more than 1 bytes"), "{error}");
    }

    #[test]
    fn a_regular_file_is_never_written_through_a_link() {
        let work = tempfile::tempdir().unwrap();
        let victim = work.path().join("victim.txt");
        std::fs::write(&victim, b"mine").unwrap();
        let profile = work.path().join("embedded.mobileprovision");
        symlink(&victim, &profile).unwrap();
        assert!(write_regular(&profile, b"profile").is_err());
        assert_eq!(std::fs::read(&victim).unwrap(), b"mine");
        let plain = work.path().join("plain.mobileprovision");
        write_regular(&plain, b"profile").unwrap();
        assert_eq!(std::fs::read(&plain).unwrap(), b"profile");
    }
}
