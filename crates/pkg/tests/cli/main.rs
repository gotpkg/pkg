//! Process-level tests: each one runs the real `pkg` binary.
//!
//! One test binary keeps link time down and lets every module share `support`. The fake mise and
//! the fake store's browser and Apple tools are shell scripts, so tests that run them are
//! Unix-only; on Windows the discovery and registry tests that never reach them still run. The
//! fake store and the fixture IPAs come from pkg-core's test support, shared with its own tests.

#[cfg(unix)]
mod bootstrap;
mod discovery;
#[cfg(unix)]
#[expect(dead_code, reason = "shared with pkg-core's store tests, which use other parts of it")]
#[path = "../../../pkg-core/tests/support/fake_store/mod.rs"]
mod fake_store;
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
mod setup;
#[cfg(unix)]
mod shims;
#[cfg(unix)]
mod store_catalog;
#[cfg(unix)]
mod store_fixture;
#[cfg(unix)]
mod store_login;
#[cfg(unix)]
mod store_members;
#[cfg(unix)]
mod store_publish;
#[cfg(unix)]
mod store_publish_ipa;
mod support;
#[cfg(unix)]
mod terminal;
#[cfg(unix)]
mod upkeep;
