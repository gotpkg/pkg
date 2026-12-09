import LatestTask
import Observation
import PkgDomain

/// Choosing a server: a typed address or a link's origin, the server's own description of itself,
/// and the person's confirmation before pkg signs in or saves anything.
@MainActor
@Observable
public final class ConnectModel {
    public enum Status: Equatable, Sendable {
        case editing
        case checking(ServerOrigin)
        /// The server answered; waiting for the person to confirm it.
        case ready(ServerDiscovery)
        case failed(ConnectFailure)
    }

    /// The address field.
    public var address: String
    public private(set) var status: Status = .editing
    /// The active connection that confirming would end, for showing both servers.
    public let replacing: ServerConnection?

    @ObservationIgnored private let session: ServerSession
    @ObservationIgnored private let discovery: any ServerDiscovering
    @ObservationIgnored private let latestCheck = LatestTask<ServerDiscovery>()

    /// - Parameter origin: The server a connection link named; pkg checks it right away.
    public init(
        session: ServerSession,
        discovery: any ServerDiscovering,
        origin: ServerOrigin? = nil
    ) {
        self.session = session
        self.discovery = discovery
        replacing = session.connection
        address = origin?.description ?? ""
        if let origin { check(origin) }
    }

    /// Checks the typed address: reduces it to an origin and asks that server about itself.
    public func check() {
        do {
            check(try ServerOrigin.typed(address))
        } catch {
            latestCheck.cancel()
            status = .failed(.invalidAddress(error))
        }
    }

    private func check(_ origin: ServerOrigin) {
        address = origin.description
        status = .checking(origin)
        latestCheck.run { [discovery] in
            try await discovery.discover(origin)
        } completion: { [weak self] result in
            switch result {
            case .success(let discovery): self?.status = .ready(discovery)
            case .failure(let error): self?.status = .failed(ConnectFailure(error))
            }
        }
    }

    /// Editing the address after a check returns to editing.
    public func edit(_ text: String) {
        address = text
        latestCheck.cancel()
        status = .editing
    }

    /// Connects to the confirmed server and starts signing in.
    public func confirm() async {
        guard case .ready(let discovery) = status else { return }
        await session.connect(to: discovery)
    }

    public func cancel() {
        latestCheck.cancel()
        session.dismissLinkRequest()
    }
}

public enum ConnectFailure: Equatable, Sendable {
    case invalidAddress(ServerOriginError)
    case unreachable
    /// The server answered, but pkg will not connect to it.
    case refused(DiscoveryError)
    /// Something answered at the address, but not as a pkg server pkg understands.
    case notAServer
    case failed(String)

    init(_ error: any Error) {
        switch error {
        case let error as DiscoveryError: self = .refused(error)
        case ServerAPIError.offline: self = .unreachable
        case ServerAPIError.unexpectedResponse: self = .notAServer
        default: self = .failed(error.localizedDescription)
        }
    }
}
