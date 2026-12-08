# ``PkgAppUpdates``

Offer your app's own updates from a private pkg store.

## Overview

PkgAppUpdates checks the store that pkg is signed in to while your app is active, offers a newer eligible build, and hands a short-lived installation URL to iOS when someone asks to install it. It also reports which build ran, so the store can show what is actually running.

The SDK uses the update credential that pkg shares with apps signed by the same development team. It never shows the store's login: when the credential is missing, expired, or revoked, it says that pkg must connect and offers to open pkg.

A successful handoff means iOS accepted the installation URL. iOS then asks the person to confirm, downloads the build, validates it, and replaces the app; the SDK cannot observe those steps. The SDK never forces an update, exits your app, or deletes data.

## Topics

### Essentials

- <doc:Adopting-in-app-updates>
- <doc:Update-lifecycle>
- ``UpdateController``
- ``UpdateConfiguration``

### State

- ``UpdateStatus``
- ``UpdateRelease``
- ``PkgConnectionReason``
- ``UpdateUnavailableReason``
- ``UpdateFailure``
- ``RunningBuild``

### Installation

- ``InstallationMode``
- ``InstallationPreparation``
- ``InstallationOutcome``

### Interface integration

- ``UpdateAction``
- ``UpdateActionButton``
- ``UpdateObservation``

### Configuration errors

- ``UpdateConfigurationError``

### Testing seams

- ``UpdateCredentialSource``
- ``SharedItemLookup``
- ``KeychainUpdateCredentialSource``
- ``UpdateServiceLoading``
- ``UpdateServiceLoadingError``
- ``URLSessionUpdateServiceLoader``
- ``InstallationHandling``
- ``ApplicationInstallationHandler``
- ``UpdatePromptStoring``
- ``UpdatePromptKey``
- ``UserDefaultsUpdatePromptStore``
- ``UpdateClock``
- ``SystemUpdateClock``
- ``AppActivityObserving``
- ``ApplicationActivityObserver``
