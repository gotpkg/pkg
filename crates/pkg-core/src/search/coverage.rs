//! How much of each catalog a search covers: what mise installs on the system pkg runs on, unless
//! the request names its sources.

use crate::SearchSource;
use crate::catalog::homebrew::IndexEntry;

/// An operating system, as far as which catalogs mise installs from on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum System {
    Macos,
    Linux,
    /// Windows and any other system, where mise has no Homebrew or App Store manager.
    Other,
}

impl System {
    pub(super) const CURRENT: System = if cfg!(target_os = "macos") {
        System::Macos
    } else if cfg!(target_os = "linux") {
        System::Linux
    } else {
        System::Other
    };
}

/// How much of one source a search covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Coverage {
    Everything,
    /// Only the casks that install nothing but fonts, which mise installs on Linux.
    Fonts,
    Nothing,
}

impl Coverage {
    /// How much of `source` a search with `managers` covers on `system`. A source `managers`
    /// names is covered in full, so a package another machine installs can still be found and
    /// declared; with no `managers`, what mise installs on `system`.
    pub(super) fn of(source: SearchSource, managers: &[SearchSource], system: System) -> Coverage {
        if !managers.is_empty() {
            return if managers.contains(&source) {
                Coverage::Everything
            } else {
                Coverage::Nothing
            };
        }
        match (system, source) {
            (System::Macos, _) | (_, SearchSource::Tool) => Coverage::Everything,
            (System::Linux, SearchSource::Brew) => Coverage::Everything,
            (System::Linux, SearchSource::Cask) => Coverage::Fonts,
            (System::Linux, SearchSource::AppStore) | (System::Other, _) => Coverage::Nothing,
        }
    }

    /// Whether a Homebrew formula or cask is within this coverage.
    pub(super) fn includes(self, entry: &IndexEntry) -> bool {
        match self {
            Coverage::Everything => true,
            Coverage::Fonts => entry.fonts_only,
            Coverage::Nothing => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Coverage::{Everything, Fonts, Nothing};
    use super::*;

    const SOURCES: [SearchSource; 4] =
        [SearchSource::Brew, SearchSource::Cask, SearchSource::Tool, SearchSource::AppStore];

    fn covered(managers: &[SearchSource], system: System) -> Vec<Coverage> {
        SOURCES.iter().map(|source| Coverage::of(*source, managers, system)).collect()
    }

    #[test]
    fn on_macos_a_search_covers_every_source() {
        assert_eq!(covered(&[], System::Macos), [Everything, Everything, Everything, Everything]);
    }

    #[test]
    fn on_linux_a_search_leaves_out_the_app_store_and_casks_other_than_fonts() {
        assert_eq!(covered(&[], System::Linux), [Everything, Fonts, Everything, Nothing]);
    }

    #[test]
    fn elsewhere_a_search_covers_mises_registry_alone() {
        assert_eq!(covered(&[], System::Other), [Nothing, Nothing, Everything, Nothing]);
    }

    #[test]
    fn named_sources_are_covered_in_full_on_every_system() {
        let named = [SearchSource::Cask, SearchSource::AppStore];
        for system in [System::Macos, System::Linux, System::Other] {
            assert_eq!(covered(&named, system), [Nothing, Everything, Nothing, Everything]);
        }
    }
}
