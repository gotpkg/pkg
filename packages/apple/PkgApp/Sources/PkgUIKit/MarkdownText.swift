import DesignSystem
import Foundation
import UIKit

/// Markdown set for reading in a text view: headings, paragraphs, lists and code blocks, with
/// inline code, emphasis and links.
public enum MarkdownText {
    public static func attributed(_ markdown: String) -> NSAttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .full,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        guard let parsed = try? AttributedString(markdown: markdown, options: options) else {
            return NSAttributedString(string: markdown, attributes: attributes(for: nil))
        }
        let output = NSMutableAttributedString()
        var block: Int?
        var item: Int?
        for run in parsed.runs {
            let intent = run.presentationIntent
            // A new block starts a new paragraph; each list item opens with a bullet.
            if let identity = intent?.components.first?.identity, identity != block {
                if block != nil, !output.string.hasSuffix("\n") {
                    output.append(NSAttributedString(string: "\n"))
                }
                block = identity
                let listItem = intent?.components.first { $0.kind.isListItem }
                if let listItem, listItem.identity != item {
                    item = listItem.identity
                    output.append(
                        NSAttributedString(string: "•\t", attributes: attributes(for: intent))
                    )
                }
            }
            var attributes = attributes(for: intent)
            if let inline = run.inlinePresentationIntent {
                attributes[.font] = font(attributes[.font] as? UIFont, inline: inline)
            }
            // Only web links: the notices' relative links name files in the repository.
            if let link = run.link, link.scheme == "https" || link.scheme == "http" {
                attributes[.link] = link
            }
            output.append(
                NSAttributedString(
                    string: String(parsed[run.range].characters),
                    attributes: attributes
                )
            )
        }
        return output
    }

    private static func attributes(for intent: PresentationIntent?) -> [NSAttributedString.Key: Any]
    {
        let paragraph = NSMutableParagraphStyle()
        paragraph.paragraphSpacing = 10
        var font = UIFont.preferredFont(forTextStyle: .subheadline)
        var color = Palette.label
        for component in intent?.components ?? [] {
            switch component.kind {
            case .header(let level):
                font =
                    UIFont.preferredFont(
                        forTextStyle: level == 1 ? .title1 : level == 2 ? .title2 : .headline
                    ).bold
                paragraph.paragraphSpacingBefore = level == 1 ? 18 : 12
                paragraph.paragraphSpacing = 6
            case .codeBlock:
                font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
                    for: .monospacedSystemFont(ofSize: 12, weight: .regular)
                )
                color = Palette.secondaryLabel
                paragraph.firstLineHeadIndent = 12
                paragraph.headIndent = 12
                paragraph.paragraphSpacing = 0
            case .listItem:
                paragraph.headIndent = 18
                paragraph.tabStops = [NSTextTab(textAlignment: .left, location: 18)]
                paragraph.paragraphSpacing = 4
            default:
                break
            }
        }
        return [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]
    }

    private static func font(_ base: UIFont?, inline: InlinePresentationIntent) -> UIFont {
        let base = base ?? .preferredFont(forTextStyle: .subheadline)
        if inline.contains(.code) {
            return .monospacedSystemFont(ofSize: base.pointSize * 0.92, weight: .regular)
        }
        var traits = base.fontDescriptor.symbolicTraits
        if inline.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
        if inline.contains(.emphasized) { traits.insert(.traitItalic) }
        return base.fontDescriptor.withSymbolicTraits(traits).map {
            UIFont(descriptor: $0, size: 0)
        }
            ?? base
    }
}

extension PresentationIntent.Kind {
    fileprivate var isListItem: Bool {
        if case .listItem = self { true } else { false }
    }
}
