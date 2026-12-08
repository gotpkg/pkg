import Foundation
import StoreDomain
import StoreFeature

/// Reads `GET /api/store` without any credential, over a session used for nothing else.
public struct DiscoveryService: StoreDiscovering {
    public init() {}

    public func discover(_ origin: StoreOrigin) async throws -> StoreDiscovery {
        let session = HTTPClients.session()
        defer { session.finishTasksAndInvalidate() }
        let client = HTTPClients.client(
            for: origin,
            transport: HTTPClients.transport(session),
            middlewares: []
        )
        do {
            guard case .ok(let ok) = try await client.getStore() else {
                throw StoreAPIError.unexpectedResponse(
                    "GET /store answered with an undocumented response"
                )
            }
            return try StoreDiscovery(try ok.body.json, asked: origin)
        } catch let error as DiscoveryError {
            throw error
        } catch {
            throw ClientErrors.map(error)
        }
    }
}
