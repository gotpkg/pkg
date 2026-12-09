//! A credential store in a directory, for the process tests only: they run the real binary and
//! must never reach the machine's Keychain or Secret Service.
//!
//! Compiled only into debug builds, which the tests use and release archives are not, so the
//! shipped pkg has no way to keep a server login in a plain file.

use std::path::PathBuf;

use pkg_core::server::SecretStore;

/// The directory to keep test logins in.
pub(crate) const VARIABLE: &str = "PKG_SERVER_TEST_CREDENTIALS";

pub(crate) struct DirectorySecrets {
    directory: PathBuf,
}

impl DirectorySecrets {
    pub(crate) fn new(directory: PathBuf) -> DirectorySecrets {
        DirectorySecrets { directory }
    }

    fn file(&self, origin: &str) -> PathBuf {
        let name: String = origin
            .chars()
            .map(|character| if character.is_ascii_alphanumeric() { character } else { '_' })
            .collect();
        self.directory.join(name)
    }
}

impl SecretStore for DirectorySecrets {
    fn name(&self) -> String {
        format!("the test credential store in {}", self.directory.display())
    }

    fn read(&self, origin: &str) -> Result<Option<String>, String> {
        match std::fs::read_to_string(self.file(origin)) {
            Ok(secret) => Ok(Some(secret)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn write(&self, origin: &str, secret: &str) -> Result<(), String> {
        std::fs::create_dir_all(&self.directory).map_err(|error| error.to_string())?;
        std::fs::write(self.file(origin), secret).map_err(|error| error.to_string())
    }

    fn delete(&self, origin: &str) -> Result<bool, String> {
        match std::fs::remove_file(self.file(origin)) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error.to_string()),
        }
    }
}
