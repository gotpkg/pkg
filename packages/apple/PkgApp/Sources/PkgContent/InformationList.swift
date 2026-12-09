import DesignSystem
import SwiftUI
import UIKit

/// Label and value rows in a standard inset-grouped list at the standard row height, the way
/// Settings and the App Store show an app's information. Long-pressing a row copies its value.
public struct InformationList: UIViewRepresentable {
    public struct Row: Hashable, Sendable {
        let label: String
        let value: String
        /// For identifiers, whose characters must be told apart.
        let monospaced: Bool

        public init(_ label: String, _ value: String, monospaced: Bool = false) {
            self.label = label
            self.value = value
            self.monospaced = monospaced
        }
    }

    let rows: [Row]

    public init(_ rows: [Row]) {
        self.rows = rows
    }

    public func makeUIView(context: Context) -> InformationCollectionView {
        InformationCollectionView()
    }

    public func updateUIView(_ view: InformationCollectionView, context: Context) {
        view.rows = rows
    }

    public func sizeThatFits(
        _ proposal: ProposedViewSize,
        uiView: InformationCollectionView,
        context: Context
    ) -> CGSize? {
        let width = proposal.width ?? uiView.bounds.width
        guard width > 0 else { return nil }
        uiView.rows = rows
        return CGSize(width: width, height: uiView.height(fitting: width))
    }
}

/// The list behind ``InformationList``: never scrolls itself, as tall as its rows.
public final class InformationCollectionView: UICollectionView, UICollectionViewDataSource,
    UICollectionViewDelegate
{
    var rows: [InformationList.Row] = [] {
        didSet {
            guard rows != oldValue else { return }
            reloadData()
            invalidateIntrinsicContentSize()
        }
    }

    private let cell = UICollectionView.CellRegistration<
        UICollectionViewListCell, InformationList.Row
    > { cell, _, row in
        var content = UIListContentConfiguration.valueCell()
        content.text = row.label
        content.secondaryText = row.value
        content.textProperties.color = Palette.label
        content.secondaryTextProperties.color = Palette.secondaryLabel
        if row.monospaced {
            content.secondaryTextProperties.font = UIFontMetrics(forTextStyle: .body).scaledFont(
                for: .monospacedSystemFont(ofSize: 17, weight: .regular)
            )
            content.secondaryTextProperties.adjustsFontForContentSizeCategory = true
        }
        cell.contentConfiguration = content
        var background = UIBackgroundConfiguration.listCell()
        background.backgroundColor = Palette.surface
        cell.backgroundConfiguration = background
    }

    init() {
        var configuration = UICollectionLayoutListConfiguration(appearance: .insetGrouped)
        configuration.backgroundColor = .clear
        configuration.separatorConfiguration.color = Palette.separator
        let layout = UICollectionViewCompositionalLayout { _, environment in
            let section = NSCollectionLayoutSection.list(
                using: configuration,
                layoutEnvironment: environment
            )
            // The rows fill the width they are given; the page sets the margins.
            section.contentInsetsReference = .none
            section.contentInsets = .zero
            return section
        }
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 44), collectionViewLayout: layout)
        backgroundColor = .clear
        isScrollEnabled = false
        dataSource = self
        delegate = self
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    /// The list's height at `width`: laid out in a frame tall enough for every row, which
    /// SwiftUI then replaces with the frame it settles on.
    func height(fitting width: CGFloat) -> CGFloat {
        frame = CGRect(x: frame.minX, y: frame.minY, width: width, height: 10_000)
        collectionViewLayout.invalidateLayout()
        layoutIfNeeded()
        return collectionViewLayout.collectionViewContentSize.height
    }

    public func collectionView(
        _ collectionView: UICollectionView,
        numberOfItemsInSection section: Int
    )
        -> Int
    {
        rows.count
    }

    public func collectionView(
        _ collectionView: UICollectionView,
        cellForItemAt indexPath: IndexPath
    ) -> UICollectionViewCell {
        collectionView.dequeueConfiguredReusableCell(
            using: cell,
            for: indexPath,
            item: rows[indexPath.item]
        )
    }

    public func collectionView(
        _ collectionView: UICollectionView,
        shouldHighlightItemAt indexPath: IndexPath
    ) -> Bool {
        false
    }

    public func collectionView(
        _ collectionView: UICollectionView,
        contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
        point: CGPoint
    ) -> UIContextMenuConfiguration? {
        guard let value = indexPaths.first.map({ rows[$0.item].value }) else { return nil }
        return UIContextMenuConfiguration(actionProvider: { _ in
            UIMenu(children: [
                UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { _ in
                    UIPasteboard.general.string = value
                }
            ])
        })
    }
}
