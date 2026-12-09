import UIKit

/// The product's spacing scale, shared by SwiftUI content and UIKit views so that hosted content
/// lines up with the native views around it.
public enum Spacing {
    /// Between a label and the value it describes.
    public static let tight: CGFloat = 4
    /// Between related controls in a group.
    public static let standard: CGFloat = 8
    /// Between groups, and around a screen's content.
    public static let relaxed: CGFloat = 20
}
