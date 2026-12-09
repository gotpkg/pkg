import Configurable
import DesignSystem
import Layout
import StoreContent
import StoreDomain
import StoreFeature
import SwiftUI
import UIKit

/// The member's profile, notifications, pkg's own updates, the store connection, and pkg's
/// acknowledgements.
final class AccountViewController: UIViewController {
    private let scope: SignedInScope
    private let session: StoreSession
    private let dependencies: StoreRootViewController.Dependencies
    private let photos: ProfilePhotoFlow
    private var profile: ProfileModel { scope.profile }
    private var notifications: NotificationsModel { scope.notifications }

    private let avatar: UIHostingController<MemberAvatar>
    private let nameLabel = Controls.label(.title2, identifier: "account.name")
    private let emailLabel = Controls.label(.subheadline, color: .secondaryLabel)
    private let profileStatus = Controls.label(
        .footnote,
        color: .systemRed,
        identifier: "account.profileStatus"
    )
    private let notificationsSwitch = UISwitch().configure {
        $0.accessibilityIdentifier = "account.notifications"
    }
    private let notificationsStatus = Controls.label(
        .footnote,
        color: .secondaryLabel,
        identifier: "account.notificationsStatus"
    )
    private lazy var openSettings = Controls.button(
        "Open Settings",
        style: .borderless(),
        identifier: "account.openSettings"
    ) { [dependencies] in dependencies.openSystemSettings() }
    private let updateStatus = Controls.label(.body, identifier: "account.update")
    private lazy var updateInstall = Controls.button(
        "Install Update",
        identifier: "account.updateInstall"
    ) {
        [dependencies] in dependencies.selfUpdate?.installUpdate()
    }
    private lazy var updateCheck = Controls.button(
        "Check for Updates",
        style: .gray(),
        identifier: "account.updateCheck"
    ) { [dependencies] in dependencies.selfUpdate?.checkForUpdates() }

    init(
        scope: SignedInScope,
        session: StoreSession,
        dependencies: StoreRootViewController.Dependencies
    ) {
        self.scope = scope
        self.session = session
        self.dependencies = dependencies
        photos = ProfilePhotoFlow(model: scope.profile)
        avatar = UIHostingController(rootView: MemberAvatar(model: scope.profile))
        super.init(nibName: nil, bundle: nil)
        title = "Account"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        avatar.sizingOptions = .intrinsicContentSize
        avatar.view.backgroundColor = .clear
        addChild(avatar)
        let notifications = notifications
        notificationsSwitch.addAction(
            UIAction { [weak notificationsSwitch] _ in
                let on = notificationsSwitch?.isOn == true
                Task { on ? await notifications.turnOn() : await notifications.turnOff() }
            },
            for: .valueChanged
        )
        let stack = UIStackView(axis: .vertical, spacing: Spacing.relaxed) {
            profileSection()
            notificationsSection()
            if dependencies.selfUpdate != nil { updateSection() }
            storeSection()
            Controls.button(
                "Acknowledgements",
                style: .borderless(),
                identifier: "account.acknowledgements"
            ) { [weak self] in self?.showAcknowledgements() }
        }
        Controls.scrollingStack(in: self, stack: stack)
        avatar.didMove(toParent: self)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        profile.activate()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        profile.deactivate()
    }

    override func updateProperties() {
        super.updateProperties()
        nameLabel.text = profile.member?.name
        emailLabel.text = profile.member?.email
        profileStatus.text =
            if case .failed(let failure) = profile.change {
                StoreCopy.failure(failure)
            } else if case .failed(let failure) = profile.status {
                StoreCopy.failure(failure)
            } else {
                nil
            }
        let status = notifications.status
        notificationsSwitch.isOn = status == .on || status == .turningOn
        notificationsSwitch.isEnabled =
            status != .turningOn && status != .turningOff && status != .unavailableInThisBuild
        notificationsStatus.text =
            StoreCopy.notifications(status)
            ?? "Get a notification when this store publishes a build."
        openSettings.isHidden = status != .denied
        if let selfUpdate = dependencies.selfUpdate {
            let summary = selfUpdate.summary
            updateStatus.text = StoreCopy.selfUpdate(summary)
            updateInstall.isHidden = !Self.isAvailable(summary)
        }
    }

    private static func isAvailable(_ summary: SelfUpdateSummary) -> Bool {
        if case .available = summary { true } else { false }
    }

    private func profileSection() -> UIView {
        UIStackView(axis: .vertical, alignment: .center, spacing: Spacing.standard) {
            avatar.view
            nameLabel
            emailLabel
            UIStackView(axis: .horizontal, spacing: Spacing.standard) {
                Controls.button("Edit Name", style: .gray(), identifier: "account.editName") {
                    [weak self] in self?.editName()
                }
                photoButton()
            }
            profileStatus
        }
    }

    private func photoButton() -> UIButton {
        var configuration = UIButton.Configuration.gray()
        configuration.title = "Photo"
        let button = UIButton(configuration: configuration)
        button.accessibilityIdentifier = "account.photo"
        button.showsMenuAsPrimaryAction = true
        button.menu = UIMenu(children: [
            UIDeferredMenuElement.uncached { [weak self] completion in
                completion(self?.photos.menuActions(presenter: self) ?? [])
            }
        ])
        return button
    }

    private func notificationsSection() -> UIView {
        UIStackView(axis: .vertical, spacing: Spacing.standard) {
            UIStackView(axis: .horizontal, alignment: .center, spacing: Spacing.standard) {
                Controls.label(.headline).configure { $0.text = "New Build Notifications" }
                notificationsSwitch
            }
            notificationsStatus
            openSettings
        }
    }

    private func updateSection() -> UIView {
        UIStackView(axis: .vertical, spacing: Spacing.standard) {
            Controls.label(.headline).configure { $0.text = "pkg Updates" }
            updateStatus
            updateInstall
            updateCheck
        }
    }

    private func storeSection() -> UIView {
        let connection = scope.connection
        return UIStackView(axis: .vertical, spacing: Spacing.standard) {
            Controls.label(.headline).configure { $0.text = connection.origin.host }
            Controls.label(.subheadline, color: .secondaryLabel, identifier: "account.store")
                .configure {
                    $0.text = connection.origin.description
                }
            Controls.button("Switch Store", style: .gray(), identifier: "account.switchStore") {
                [weak self] in self?.switchStore()
            }
            Controls.button("Sign Out", style: .tinted(), identifier: "account.signOut") {
                [weak self] in self?.confirmSignOut()
            }
        }
    }

    private func editName() {
        let profile = profile
        let alert = UIAlertController(title: "Your Name", message: nil, preferredStyle: .alert)
        alert.addTextField { $0.text = profile.member?.name }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(
            UIAlertAction(title: "Save", style: .default) { [weak alert] _ in
                let name = alert?.textFields?.first?.text ?? ""
                Task { await profile.rename(to: name) }
            }
        )
        present(alert, animated: true)
    }

    private func switchStore() {
        let connect = ConnectViewController(
            model: ConnectModel(session: session, discovery: dependencies.discovery),
            isModal: true
        )
        present(UINavigationController(rootViewController: connect), animated: true)
    }

    private func showAcknowledgements() {
        navigationController?.pushViewController(
            AcknowledgementsViewController(text: dependencies.acknowledgements()),
            animated: true
        )
    }

    private func confirmSignOut() {
        let session = session
        let sheet = UIAlertController(
            title: "Sign Out of \(scope.connection.origin.host)?",
            message:
                "pkg removes its sign-in, notifications, and the credential apps use to update themselves from this iPhone.",
            preferredStyle: .actionSheet
        )
        sheet.addAction(
            UIAlertAction(title: "Sign Out", style: .destructive) { _ in
                Task { await session.signOut() }
            }
        )
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        sheet.popoverPresentationController?.sourceView = view
        present(sheet, animated: true)
    }
}
