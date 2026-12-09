import Foundation
import PkgDomain
import PkgFeature

/// Reads `GET /api/server` without any credential, over a session used for nothing else.
public struct DiscoveryService: ServerDiscovering {
    public init() {}

    public func discover(_ origin: ServerOrigin) async throws -> ServerDiscovery {
        let session = HTTPClients.session()
        defer { session.finishTasksAndInvalidate() }
        let client = HTTPClients.client(
            for: origin,
            transport: HTTPClients.transport(session),
            middlewares: []
        )
        do {
            guard case .ok(let ok) = try await client.getServer() else {
                throw ServerAPIError.unexpectedResponse(
                    "GET /server answered with an undocumented response"
                )
            }
            return try ServerDiscovery(try ok.body.json, asked: origin)
        } catch let error as DiscoveryError {
            throw error
        } catch {
            throw ClientErrors.map(error)
        }
    }
}
