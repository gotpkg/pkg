import Foundation
import StoreDomain
import StoreFeature
import StoreOpenAPI

/// Domain values from the generated client's schemas. A value that breaks the contract becomes
/// ``StoreAPIError/unexpectedResponse(_:)`` rather than a guess.
extension Member {
    init(_ me: Components.Schemas.Me) {
        self.init(
            id: me.memberId,
            email: me.email,
            name: me.name,
            initials: me.initials,
            hasImage: me.imageUrl != nil,
            isAdministrator: me.role == "administrator"
        )
    }
}

extension CatalogApp {
    init(_ app: Components.Schemas.App) {
        self.init(
            id: app.id,
            name: app.name,
            description: app.description,
            bundleID: app.bundleId,
            teamID: app.teamId,
            hasArtwork: app.artworkUrl != nil,
            current: app.current.map(Artifact.init),
            caller: CallerAppState(app.caller)
        )
    }
}

extension CallerAppState {
    init(_ caller: Components.Schemas.CallerAppState) {
        self.init(
            lastRequest: caller.lastRequest.map {
                Request(artifactID: $0.artifactId, requestedAt: $0.requestedAt)
            },
            lastReport: caller.lastReport.map {
                Report(version: $0.version, build: $0.build, lastSeenAt: $0.lastSeenAt)
            },
            updateAvailable: caller.updateAvailable
        )
    }
}

extension Artifact {
    init(_ artifact: Components.Schemas.Artifact) {
        self.init(
            id: artifact.id,
            version: artifact.version,
            build: artifact.build,
            size: artifact.size,
            minimumOS: artifact.minimumOS,
            signingMode: SigningMode(wire: artifact.signingMode),
            profileExpiresAt: artifact.profileExpiresAt,
            publishedAt: artifact.publishedAt,
            state: State(wire: artifact.state),
            isCurrent: artifact.current,
            notes: artifact.notes,
            compatibilityChanges: artifact.compatibilityChanges.map(CompatibilityChange.init)
        )
    }
}

extension Artifact.SigningMode {
    init(wire: String) {
        self =
            switch wire {
            case "development": .development
            case "ad-hoc": .adHoc
            default: .other(wire)
            }
    }
}

extension Artifact.State {
    init(wire: String) {
        self =
            switch wire {
            case "available": .available
            case "withdrawn": .withdrawn
            case "expired": .expired
            default: .other(wire)
            }
    }
}

extension CompatibilityChange {
    init(_ change: Components.Schemas.CompatibilityChange) {
        self.init(kind: Kind(wire: change.kind), previous: change.previous, current: change.current)
    }
}

extension CompatibilityChange.Kind {
    init(wire: String) {
        self =
            switch wire {
            case "icloud-containers": .iCloudContainers
            case "icloud-environment": .iCloudEnvironment
            case "aps-environment": .pushEnvironment
            case "app-groups": .appGroups
            case "keychain-access-groups": .keychainAccessGroups
            case "associated-domains": .associatedDomains
            default: .other(wire)
            }
    }
}

extension ReportedInstallation {
    init(_ installation: Components.Schemas.Installation) {
        self.init(
            id: installation.id,
            appID: installation.appId,
            appName: installation.appName,
            bundleID: installation.bundleId,
            version: installation.version,
            build: installation.build,
            osVersion: installation.osVersion,
            firstSeenAt: installation.firstSeenAt,
            lastSeenAt: installation.lastSeenAt,
            updateAvailable: installation.updateAvailable
        )
    }
}

extension InstallationGrant {
    init(_ grant: Components.Schemas.InstallationGrant) throws {
        guard let url = URL(string: grant.itmsServicesUrl), url.scheme == "itms-services" else {
            throw StoreAPIError.unexpectedResponse("the grant's URL is not an itms-services URL")
        }
        self.init(artifactID: grant.artifactId, itmsServicesURL: url, expiresAt: grant.expiresAt)
    }
}

extension IssuedUpdateCredential {
    init(_ credential: Components.Schemas.UpdateCredential, expected origin: StoreOrigin) throws {
        guard (try? StoreOrigin(credential.origin)) == origin else {
            throw StoreAPIError.unexpectedResponse("the update credential names another store")
        }
        self.init(
            origin: origin,
            protocolVersion: credential.protocolVersion,
            credential: credential.credential,
            expiresAt: credential.expiresAt
        )
    }
}

extension StoreDiscovery {
    init(_ document: Components.Schemas.StoreDiscovery, asked origin: StoreOrigin) throws {
        let oauth = document.oauth
        guard let authorization = URL(string: oauth.authorizationEndpoint),
            let token = URL(string: oauth.tokenEndpoint),
            let revocation = URL(string: oauth.revocationEndpoint),
            let redirect = URL(string: oauth.ios.redirectUri)
        else { throw StoreAPIError.unexpectedResponse("an OAuth endpoint is not a URL") }
        try self.init(
            asked: origin,
            name: document.name,
            statedOrigin: document.origin,
            protocolVersions: document.protocolVersions,
            oauth: OAuthConfiguration(
                issuer: oauth.issuer,
                authorizationEndpoint: authorization,
                tokenEndpoint: token,
                revocationEndpoint: revocation,
                audience: oauth.audience,
                scopes: oauth.scopes,
                clientID: oauth.ios.clientId,
                redirectURI: redirect
            )
        )
    }
}
