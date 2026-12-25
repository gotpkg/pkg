import Foundation

/// The update protocol's operations, each reading pkg's shared item first so a renewed or revoked credential takes
/// effect at once.
struct UpdateService: Sendable {
    let clock: any UpdateClock
    let configuration: UpdateConfiguration
    let credentialSource: any UpdateCredentialSource
    let loader: any UpdateServiceLoading
    let operatingSystem: OperatingSystem

    /// Checks for an update, or returns `nil` when cancelled.
    func check() async -> CheckResult? {
        let credential: UpdateCredential
        switch await resolveCredential() {
        case .unusable(let status, let knownOrigin):
            return CheckResult(status: status, knownOrigin: knownOrigin)
        case .usable(let usable):
            credential = usable
        }
        do throws(ServiceTransportError) {
            let reply = try await client(credential).post("check", body: checkRequest)
            return checkResult(reply, origin: credential.origin)
        } catch {
            switch error {
            case .cancelled: return nil
            case .failed(let failure):
                return CheckResult(status: .failed(failure), knownOrigin: credential.origin)
            }
        }
    }

    /// Requests a grant for exactly the release's artifact from the server that offered it.
    func requestGrant(for release: UpdateRelease) async -> GrantResult {
        let credential: UpdateCredential
        switch await resolveCredential() {
        case .unusable(let status, _):
            return .unusable(status)
        case .usable(let usable):
            credential = usable
        }
        guard credential.origin.url == release.serverOrigin else {
            return .offerStale
        }
        let request = GrantRequest(
            teamId: configuration.teamIdentifier,
            bundleId: configuration.runningBuild.bundleIdentifier,
            artifactId: release.artifactID
        )
        do throws(ServiceTransportError) {
            let reply = try await client(credential).post("grants", body: request)
            return grantResult(reply, origin: credential.origin)
        } catch {
            switch error {
            case .cancelled: return .cancelled
            case .failed(let failure): return .failed(failure)
            }
        }
    }

    /// Sends a launch report.
    func send(_ report: LaunchReport) async -> ReportResult {
        guard case .usable(let credential) = await resolveCredential() else {
            return .pending(retryAfter: nil)
        }
        do throws(ServiceTransportError) {
            return reportResult(try await client(credential).post("launch-reports", body: report))
        } catch {
            return error == .cancelled ? .cancelled : .pending(retryAfter: nil)
        }
    }

    /// The server a launch belongs to: the pinned origin, or else the origin of a readable shared item, even an
    /// expired one.
    func knownOrigin() async -> ServerOrigin? {
        switch await resolveCredential() {
        case .usable(let credential): credential.origin
        case .unusable(_, let knownOrigin): knownOrigin
        }
    }

    private var checkRequest: CheckRequest {
        CheckRequest(
            teamId: configuration.teamIdentifier,
            bundleId: configuration.runningBuild.bundleIdentifier,
            version: configuration.runningBuild.version,
            build: configuration.runningBuild.build,
            osVersion: operatingSystem.version
        )
    }

    private func resolveCredential() async -> CredentialResolution {
        let lookup = await credentialSource.sharedItem(
            accessGroup: configuration.keychainAccessGroup
        )
        return SharedUpdateItem.resolve(
            lookup,
            pinnedOrigin: configuration.pinnedServerOrigin,
            now: clock.now
        )
    }

    private func client(_ credential: UpdateCredential) -> UpdateServiceClient {
        UpdateServiceClient(credential: credential, loader: loader, now: { [clock] in clock.now })
    }

    private func checkResult(_ reply: ServiceReply, origin: ServerOrigin) -> CheckResult {
        switch reply {
        case .success(let body):
            guard
                let response = try? CheckResponse(
                    decoding: body,
                    origin: origin,
                    runningBuild: configuration.runningBuild
                )
            else {
                return CheckResult(status: .failed(.invalidResponse), knownOrigin: origin)
            }
            return CheckResult(
                status: response.status,
                runningBuildWithdrawn: response.runningBuildWithdrawn,
                knownOrigin: origin
            )
        case .refused(let statusCode, let problemCode):
            let status =
                ProblemCode.credentialStatus(for: problemCode)
                ?? .failed(.unexpectedResponse(statusCode: statusCode, problemCode: problemCode))
            return CheckResult(status: status, knownOrigin: origin)
        case .unavailable(let retryAfter):
            return CheckResult(
                status: .failed(.serviceUnavailable(retryAfter: retryAfter)),
                knownOrigin: origin
            )
        }
    }

    private func grantResult(_ reply: ServiceReply, origin: ServerOrigin) -> GrantResult {
        switch reply {
        case .success(let body):
            guard let grant = try? InstallationGrant(decoding: body, origin: origin) else {
                return .failed(.invalidResponse)
            }
            return .granted(grant.installationURL)
        case .refused(_, let problemCode) where problemCode == ProblemCode.offerStale:
            return .offerStale
        case .refused(let statusCode, let problemCode):
            if let status = ProblemCode.credentialStatus(for: problemCode) {
                return .unusable(status)
            }
            return .failed(.unexpectedResponse(statusCode: statusCode, problemCode: problemCode))
        case .unavailable(let retryAfter):
            return .failed(.serviceUnavailable(retryAfter: retryAfter))
        }
    }

    private func reportResult(_ reply: ServiceReply) -> ReportResult {
        switch reply {
        case .success:
            return .delivered
        case .unavailable(let retryAfter):
            return .pending(retryAfter: retryAfter)
        case .refused(let statusCode, let problemCode):
            let isTransient =
                statusCode >= 500 || statusCode == 408
                || ProblemCode.credentialStatus(for: problemCode) != nil
            return isTransient ? .pending(retryAfter: nil) : .rejected
        }
    }
}

/// What a check found, for the controller to apply.
struct CheckResult: Equatable, Sendable {
    var status: UpdateStatus
    var runningBuildWithdrawn: Bool?
    var knownOrigin: ServerOrigin?
}

enum GrantResult: Equatable, Sendable {
    case cancelled
    case failed(UpdateFailure)
    case granted(URL)
    case offerStale
    case unusable(UpdateStatus)
}

enum ReportResult: Equatable, Sendable {
    case cancelled
    case delivered
    case pending(retryAfter: Date?)
    case rejected
}
