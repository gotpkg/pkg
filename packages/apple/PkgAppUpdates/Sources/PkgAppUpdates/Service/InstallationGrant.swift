import Foundation

/// A decoded installation grant: the `itms-services` URL to hand to iOS.
struct InstallationGrant: Equatable, Sendable {
    let installationURL: URL

    /// Decodes a grant, requiring an `itms-services` download-manifest URL whose manifest is on the server's origin.
    init(decoding body: Data, origin: ServerOrigin) throws(JSONFields.Mismatch) {
        let fields = try JSONFields(parsing: body)
        _ = try fields.date("expiresAt")
        let text = try fields.string("itmsServicesUrl")
        guard let components = URLComponents(string: text),
            components.scheme == "itms-services",
            let queryItems = components.queryItems,
            queryItems.contains(URLQueryItem(name: "action", value: "download-manifest")),
            let manifest = queryItems.first(where: { $0.name == "url" })?.value,
            let manifestURL = URL(string: manifest),
            Self.isOnOrigin(manifestURL, origin),
            let url = components.url
        else {
            throw JSONFields.Mismatch()
        }
        installationURL = url
    }

    private static func isOnOrigin(_ url: URL, _ origin: ServerOrigin) -> Bool {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return false
        }
        components.path = ""
        components.query = nil
        components.fragment = nil
        return components.url.flatMap(ServerOrigin.init) == origin
    }
}
