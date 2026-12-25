//! Process-level tests: each one runs the real `pkg` binary.
//!
//! One test binary keeps link time down and lets every module share `support`. The fake mise and
//! the fake server's browser and Apple tools are shell scripts, so tests that run them are
//! Unix-only; on Windows the discovery and registry tests that never reach them still run. The
//! fake server and the fixture IPAs come from pkg-core's test support, shared with its own tests.

#[cfg(unix)]
mod bootstrap;
mod discovery;
#[cfg(unix)]
#[expect(dead_code, reason = "shared with pkg-core's server tests, which use other parts of it")]
#[path = "../../../pkg-core/tests/support/fake_server/mod.rs"]
mod fake_server;
#[cfg(unix)]
mod install;
#[cfg(unix)]
#[expect(dead_code, reason = "shared with pkg-core, whose unit tests use other parts of it")]
#[path = "../../../pkg-core/tests/support/ipa_fixture.rs"]
mod ipa_fixture;
#[cfg(unix)]
mod queries;
mod reference;
mod registry;
#[cfg(unix)]
mod remove;
#[cfg(unix)]
mod server_catalog;
#[cfg(unix)]
mod server_devices;
#[cfg(unix)]
mod server_fixture;
#[cfg(unix)]
mod server_groups;
#[cfg(unix)]
mod server_login;
#[cfg(unix)]
mod server_members;
#[cfg(unix)]
mod server_publish;
#[cfg(unix)]
mod server_publish_ipa;
#[cfg(unix)]
mod server_publish_presence;
#[cfg(unix)]
mod server_resign;
#[cfg(target_os = "macos")]
mod server_resign_watch;
#[cfg(unix)]
mod setup;
#[cfg(unix)]
mod shims;
mod support;
#[cfg(unix)]
mod terminal;
#[cfg(unix)]
mod upkeep;
