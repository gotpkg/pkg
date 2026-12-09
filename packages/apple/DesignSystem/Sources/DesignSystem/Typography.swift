import CoreText
import SwiftUI
import UIKit

/// pkg's type: heavy italic Barlow for the few display moments, Barlow Bold for section titles,
/// and the system font for everything people read. Every size follows Dynamic Type.
@MainActor
public enum Typography {
    private static var registered = false

    /// Makes the bundled Barlow faces available by name. Idempotent; the shell calls it before
    /// the first screen appears.
    public static func registerFonts() {
        guard !registered else { return }
        registered = true
        let urls = Bundle.module.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? []
        CTFontManagerRegisterFontURLs(urls as CFArray, .process, true, nil)
    }

    /// Heavy italic Barlow, pkg's display face.
    public static func display(_ size: CGFloat, relativeTo style: UIFont.TextStyle = .largeTitle)
        -> UIFont
    {
        barlow("Barlow-ExtraBoldItalic", size, style, fallback: .heavy)
    }

    /// Barlow Bold, for section titles.
    public static func heading(_ size: CGFloat, relativeTo style: UIFont.TextStyle = .title2)
        -> UIFont
    {
        barlow("Barlow-Bold", size, style, fallback: .bold)
    }

    /// Barlow SemiBold, for the small uppercase labels above a title.
    public static func eyebrow(_ size: CGFloat = 13, relativeTo style: UIFont.TextStyle = .footnote)
        -> UIFont
    {
        barlow("Barlow-SemiBold", size, style, fallback: .semibold)
    }

    private static func barlow(
        _ name: String,
        _ size: CGFloat,
        _ style: UIFont.TextStyle,
        fallback weight: UIFont.Weight
    ) -> UIFont {
        registerFonts()
        let font = UIFont(name: name, size: size) ?? .systemFont(ofSize: size, weight: weight)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }
}

extension Font {
    @MainActor
    public static func pkgDisplay(_ size: CGFloat, relativeTo style: Font.TextStyle = .largeTitle)
        -> Font
    {
        Typography.registerFonts()
        return .custom("Barlow-ExtraBoldItalic", size: size, relativeTo: style)
    }

    @MainActor
    public static func pkgHeading(_ size: CGFloat, relativeTo style: Font.TextStyle = .title2)
        -> Font
    {
        Typography.registerFonts()
        return .custom("Barlow-Bold", size: size, relativeTo: style)
    }

    @MainActor
    public static func pkgEyebrow(
        _ size: CGFloat = 13,
        relativeTo style: Font.TextStyle = .footnote
    )
        -> Font
    {
        Typography.registerFonts()
        return .custom("Barlow-SemiBold", size: size, relativeTo: style)
    }
}

/// The hand-drawn "pkg" wordmark, with ink letters on light backgrounds and paper letters on dark.
public enum Wordmark {
    @MainActor public static var image: UIImage? {
        UIImage(named: "Wordmark", in: .module, with: nil)
    }
}
