import Configurable
import DesignSystem
import Layout
import StoreDomain
import UIKit

/// Moves and zooms an upright photo under a fixed square; the square's contents become the
/// profile image.
final class CropViewController: UIViewController {
    private let image: CGImage
    private let onChoose: @MainActor (ProfileImageCrop) -> Void
    private let scrollView = UIScrollView().configure {
        $0.showsHorizontalScrollIndicator = false
        $0.showsVerticalScrollIndicator = false
        $0.bouncesZoom = true
        $0.contentInsetAdjustmentBehavior = .never
        $0.accessibilityIdentifier = "crop.area"
    }
    private let imageView: UIImageView
    private let frameView = UIView().configure {
        $0.isUserInteractionEnabled = false
        $0.layer.borderColor = UIColor.white.cgColor
        $0.layer.borderWidth = 2
    }

    init(image: CGImage, onChoose: @escaping @MainActor (ProfileImageCrop) -> Void) {
        self.image = image
        self.onChoose = onChoose
        imageView = UIImageView(image: UIImage(cgImage: image, scale: 1, orientation: .up))
        super.init(nibName: nil, bundle: nil)
        title = "Move and Scale"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    private var imageSize: CGSize { CGSize(width: image.width, height: image.height) }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        navigationItem.leftBarButtonItem = UIBarButtonItem(
            systemItem: .cancel,
            primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) }
        )
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "Choose",
            primaryAction: UIAction { [weak self] _ in self?.choose() }
        )
        navigationItem.rightBarButtonItem?.accessibilityIdentifier = "crop.choose"
        scrollView.delegate = self
        imageView.frame = CGRect(origin: .zero, size: imageSize)
        scrollView.addSubview(imageView)
        scrollView.contentSize = imageSize
        view.addSubview(scrollView)
        view.addSubview(frameView)
        scrollView.pin(to: view)
    }

    /// The square side: the safe area's shorter side, inset.
    private var side: CGFloat {
        let bounds = view.safeAreaLayoutGuide.layoutFrame
        return max(1, min(bounds.width, bounds.height) - Spacing.relaxed * 2)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let side = side
        let safe = view.safeAreaLayoutGuide.layoutFrame
        frameView.frame = CGRect(
            x: safe.midX - side / 2,
            y: safe.midY - side / 2,
            width: side,
            height: side
        )
        let fill = max(side / imageSize.width, side / imageSize.height)
        if scrollView.minimumZoomScale != fill {
            scrollView.minimumZoomScale = fill
            scrollView.maximumZoomScale = max(fill * 4, 1)
            scrollView.zoomScale = fill
        }
        // Insets let any part of the photo move under the square.
        scrollView.contentInset = UIEdgeInsets(
            top: frameView.frame.minY,
            left: frameView.frame.minX,
            bottom: view.bounds.height - frameView.frame.maxY,
            right: view.bounds.width - frameView.frame.maxX
        )
    }

    private func choose() {
        let origin = CGPoint(
            x: scrollView.contentOffset.x + frameView.frame.minX,
            y: scrollView.contentOffset.y + frameView.frame.minY
        )
        let crop = ProfileImageCrop(
            imageSize: imageSize,
            frameOrigin: origin,
            frameSide: side,
            scale: scrollView.zoomScale
        )
        dismiss(animated: true)
        onChoose(crop)
    }
}

extension CropViewController: UIScrollViewDelegate {
    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        imageView
    }
}
