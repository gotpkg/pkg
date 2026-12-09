import DesignSystem
import PkgFeature
import SwiftUI
import UIKit

/// The member's profile image, or their initials without one.
public struct MemberAvatar: View {
    let model: ProfileModel
    let side: CGFloat

    public init(model: ProfileModel, side: CGFloat = 96) {
        self.model = model
        self.side = side
    }

    public var body: some View {
        Group {
            if let data = model.image, let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Text(model.member?.initials ?? "")
                    .font(.system(size: side * 0.4, weight: .semibold, design: .rounded))
                    .foregroundStyle(Color.pkgInk)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.pkgYellow.gradient)
            }
        }
        .frame(width: side, height: side)
        .clipShape(.circle)
        .accessibilityLabel(model.member.map { "Profile image of \($0.name)" } ?? "Profile image")
    }
}
