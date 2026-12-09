import SwiftUI
import UIKit

/// pkg's colors: gotpkg.dev's paper, ink and parcel-label yellow, for light and dark appearance.
public enum Palette {
    public static let yellow = rgb(0xFED90A)
    public static let ink = rgb(0x161619)

    /// Behind every screen.
    public static let background = dynamic(light: 0xF7F5ED, dark: 0x101012)
    /// Cards, grouped rows and sheets on the background.
    public static let surface = dynamic(light: 0xFFFDF7, dark: 0x1D1D21)
    /// A quiet control or chip on a surface.
    public static let fill = dynamic(light: 0xECE9DE, dark: 0x2B2B30)
    public static let label = dynamic(light: 0x161619, dark: 0xF7F5ED)
    public static let secondaryLabel = dynamic(light: 0x55544D, dark: 0xB8B7B0)
    public static let tertiaryLabel = dynamic(light: 0x7B7970, dark: 0x8E8D87)
    public static let separator = dynamic(light: 0xD2CEC0, dark: 0x34343A)
    /// Links, selected tabs, switches and glyphs: yellow on ink, and ink on paper, where yellow
    /// has too little contrast and darkened yellow turns muddy.
    public static let tint = dynamic(light: 0x161619, dark: 0xFED90A)
    /// Text and glyphs on yellow.
    public static let onYellow = ink
    public static let warning = dynamic(light: 0xB4470C, dark: 0xFF8F57)
    public static let danger = dynamic(light: 0xB3261E, dark: 0xFF8F85)
    public static let success = dynamic(light: 0x2E6B3A, dark: 0x93D3A2)

    private static func rgb(_ value: Int) -> UIColor {
        UIColor(
            red: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }

    private static func dynamic(light: Int, dark: Int) -> UIColor {
        let light = rgb(light)
        let dark = rgb(dark)
        return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    }
}

extension Color {
    public static let pkgYellow = Color(uiColor: Palette.yellow)
    public static let pkgInk = Color(uiColor: Palette.ink)
    public static let pkgBackground = Color(uiColor: Palette.background)
    public static let pkgSurface = Color(uiColor: Palette.surface)
    public static let pkgFill = Color(uiColor: Palette.fill)
    public static let pkgLabel = Color(uiColor: Palette.label)
    public static let pkgSecondaryLabel = Color(uiColor: Palette.secondaryLabel)
    public static let pkgTertiaryLabel = Color(uiColor: Palette.tertiaryLabel)
    public static let pkgSeparator = Color(uiColor: Palette.separator)
    public static let pkgTint = Color(uiColor: Palette.tint)
    public static let pkgWarning = Color(uiColor: Palette.warning)
    public static let pkgDanger = Color(uiColor: Palette.danger)
    public static let pkgSuccess = Color(uiColor: Palette.success)
}
