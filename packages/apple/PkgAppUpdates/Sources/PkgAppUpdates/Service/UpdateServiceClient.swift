import Foundation

/// Sends update-protocol requests to one server with one credential.
struct UpdateServiceClient: Sendable {
    static let maximumResponseSize = 256 * 1024

    let credential: UpdateCredential
    let loader: any UpdateServiceLoading
    let now: @Sendable () -> Date

    func post(_ path: String, body: some Encodable) async throws(ServiceTransportError)
        -> ServiceReply
    {
        let (data, response) = try await send(request(path, body: body))
        guard data.count <= Self.maximumResponseSize else {
            throw .failed(.responseTooLarge)
        }
        switch response.statusCode {
        case 200..<300:
            return .success(data)
        case 429, 503:
            return .unavailable(retryAfter: retryDeadline(response))
        default:
            return .refused(statusCode: response.statusCode, problemCode: ProblemCode.parse(data))
        }
    }

    private func request(_ path: String, body: some Encodable) -> URLRequest {
        var request = URLRequest(url: credential.origin.endpoint("api/updates/v1/\(path)"))
        request.httpMethod = "POST"
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        // The request bodies contain only strings, which always encode.
        request.httpBody = try! encoder.encode(body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(credential.secret)", forHTTPHeaderField: "Authorization")
        return request
    }

    private func send(_ request: URLRequest) async throws(ServiceTransportError) -> (
        Data, HTTPURLResponse
    ) {
        do {
            return try await loader.response(
                for: request,
                maximumBodySize: Self.maximumResponseSize
            )
        } catch is CancellationError {
            throw .cancelled
        } catch UpdateServiceLoadingError.responseTooLarge {
            throw .failed(.responseTooLarge)
        } catch UpdateServiceLoadingError.invalidResponse {
            throw .failed(.invalidResponse)
        } catch {
            throw Task.isCancelled || (error as? URLError)?.code == .cancelled
                ? .cancelled : .failed(.connectionFailed)
        }
    }

    private func retryDeadline(_ response: HTTPURLResponse) -> Date? {
        guard let value = response.value(forHTTPHeaderField: "Retry-After"),
            let seconds = Int(value.trimmingCharacters(in: .whitespaces)), seconds >= 0
        else {
            return nil
        }
        return now().addingTimeInterval(TimeInterval(seconds))
    }
}
