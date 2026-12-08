import LatestTask
import Observation
import StoreDomain

/// Choosing a store: a typed address or a link's origin, the store's own description of itself,
/// and the person's confirmation before pkg signs in or saves anything.
@MainActor
@Observable
public final class ConnectModel {
    public enum Status: Equatable, Sendable {
        case editing
        case checking(StoreOrigin)
        /// The store answered; waiting for the person to confirm it.
        case ready(StoreDiscovery)
        case failed(ConnectFailure)
    }

    /// The address field.
    public var address: String
    public private(set) var status: Status = .editing
    /// The active connection that confirming would end, for showing both stores.
    public let replacing: StoreConnection?

    @ObservationIgnored private let session: StoreSession
    @ObservationIgnored private let discovery: any StoreDiscovering
    @ObservationIgnored private let latestCheck = LatestTask<StoreDiscovery>()

    /// - Parameter origin: The store a connection link named; pkg checks it right away.
    public init(session: StoreSession, discovery: any StoreDiscovering, origin: StoreOrigin? = nil)
    {
        self.session = session
        self.discovery = discovery
        replacing = session.connection
        address = origin?.description ?? ""
        if let origin { check(origin) }
    }

    /// Checks the typed address: reduces it to an origin and asks that store about itself.
    public func check() {
        do {
            check(try StoreOrigin.typed(address))
        } catch {
            latestCheck.cancel()
            status = .failed(.invalidAddress(error))
        }
    }

    private func check(_ origin: StoreOrigin) {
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

    /// Connects to the confirmed store and starts signing in.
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
    case invalidAddress(StoreOriginError)
    case unreachable
    /// The store answered, but pkg will not connect to it.
    case refused(DiscoveryError)
    case failed(String)

    init(_ error: any Error) {
        switch error {
        case let error as DiscoveryError: self = .refused(error)
        case StoreAPIError.offline: self = .unreachable
        default: self = .failed(error.localizedDescription)
        }
    }
}
