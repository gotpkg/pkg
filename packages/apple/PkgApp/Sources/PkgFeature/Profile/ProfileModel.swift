import CoreGraphics
import Foundation
import LatestTask
import Observation
import PkgDomain

/// The signed-in member's name and image.
@MainActor
@Observable
public final class ProfileModel {
    public enum Change: Equatable, Sendable {
        case idle
        case saving
        case failed(LoadFailure)
    }

    public private(set) var member: Member?
    /// The image's bytes, or `nil` without one: show ``Member/initials`` then.
    public private(set) var image: Data?
    public private(set) var status: LoadStatus = .idle
    public private(set) var change: Change = .idle

    @ObservationIgnored private let api: any ServerAPI
    @ObservationIgnored private let encoder: any ProfileImageEncoding
    @ObservationIgnored private let latestLoad = LatestTask<(Member, Data?)>()

    public init(api: any ServerAPI, encoder: any ProfileImageEncoding) {
        self.api = api
        self.encoder = encoder
    }

    public func activate() {
        switch status {
        case .idle, .failed: refresh()
        case .loading, .loaded: break
        }
    }

    public func deactivate() {
        latestLoad.cancel()
        if status == .loading { status = .idle }
    }

    public func refresh() {
        status = .loading
        latestLoad.run { [api] in
            let member = try await api.me()
            let image = member.hasImage ? try await api.memberImage(member.id) : nil
            return (member, image)
        } completion: { [weak self] result in
            switch result {
            case .success(let (member, image)):
                self?.member = member
                self?.image = image
                self?.status = .loaded
            case .failure(let error):
                self?.status = .failed(LoadFailure(error))
            }
        }
    }

    /// Saves a new display name. Surrounding whitespace is removed, and an empty name is
    /// refused without asking the server.
    public func rename(to name: String) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != member?.name else { return }
        await save { member = try await api.updateName(trimmed) }
    }

    /// Decodes a photo upright, for the person to crop.
    public func uprightImage(from data: Data) throws -> CGImage {
        try encoder.uprightImage(from: data)
    }

    /// Uploads the square the person chose as a JPEG within the server's limits.
    public func uploadImage(_ image: CGImage, cropping crop: ProfileImageCrop) async {
        await save {
            let jpeg = try encoder.jpeg(of: image, cropping: crop)
            member = try await api.uploadImage(jpeg: jpeg)
            self.image = jpeg
        }
    }

    public func removeImage() async {
        await save {
            member = try await api.deleteImage()
            image = nil
        }
    }

    private func save(_ body: () async throws -> Void) async {
        change = .saving
        do {
            try await body()
            change = .idle
        } catch {
            change = .failed(LoadFailure(error))
        }
    }
}
