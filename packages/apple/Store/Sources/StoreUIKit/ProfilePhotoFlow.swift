import PhotosUI
import StoreDomain
import StoreFeature
import UIKit
import UniformTypeIdentifiers

/// Choosing a profile photo: from the camera or the photo library, decoded upright, cropped to a
/// square by the person, then uploaded.
@MainActor
final class ProfilePhotoFlow: NSObject {
    private let model: ProfileModel
    private weak var presenter: UIViewController?

    init(model: ProfileModel) {
        self.model = model
    }

    func menuActions(presenter: UIViewController?) -> [UIMenuElement] {
        self.presenter = presenter
        var actions: [UIMenuElement] = []
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            actions.append(
                UIAction(title: "Take Photo", image: UIImage(systemName: "camera")) {
                    [weak self] _ in
                    self?.takePhoto()
                }
            )
        }
        actions.append(
            UIAction(title: "Choose Photo", image: UIImage(systemName: "photo")) { [weak self] _ in
                self?.choosePhoto()
            }
        )
        if model.member?.hasImage == true {
            let model = model
            actions.append(
                UIAction(
                    title: "Remove Photo",
                    image: UIImage(systemName: "trash"),
                    attributes: .destructive
                ) { _ in Task { await model.removeImage() } }
            )
        }
        return actions
    }

    private func takePhoto() {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = self
        presenter?.present(picker, animated: true)
    }

    private func choosePhoto() {
        var configuration = PHPickerConfiguration()
        configuration.filter = .images
        configuration.selectionLimit = 1
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = self
        presenter?.present(picker, animated: true)
    }

    /// Decodes the photo upright and asks the person for the square.
    private func crop(_ data: Data) {
        guard let image = try? model.uprightImage(from: data) else {
            let alert = Controls.alert(
                title: "Photo Not Readable",
                message: "pkg couldn't read that photo. Choose another one.",
                onDismiss: {}
            )
            presenter?.present(alert, animated: true)
            return
        }
        let model = model
        let crop = CropViewController(image: image) { crop in
            Task { await model.uploadImage(image, cropping: crop) }
        }
        presenter?.present(UINavigationController(rootViewController: crop), animated: true)
    }
}

extension ProfilePhotoFlow: PHPickerViewControllerDelegate {
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider else { return }
        provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) {
            [weak self] data, _ in
            Task { @MainActor in
                if let data { self?.crop(data) }
            }
        }
    }
}

extension ProfilePhotoFlow: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    func imagePickerController(
        _ picker: UIImagePickerController,
        didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
        picker.dismiss(animated: true)
        // JPEG keeps the camera's orientation as metadata, which decoding then draws upright.
        if let data = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 1) {
            crop(data)
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
    }
}
