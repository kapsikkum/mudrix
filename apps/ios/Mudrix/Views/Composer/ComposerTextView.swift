import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The composer's text field as a UITextView, so pasting images works: the keyboard's paste
/// button and the edit menu hand images to `onPaste` instead of dropping them (SwiftUI's
/// TextField only takes text). Grows up to `maxLines`, then scrolls.
struct ComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var selection: NSRange
    @Binding var isFocused: Bool
    let placeholder: String
    let font: UIFont
    let textColor: UIColor
    let placeholderColor: UIColor
    let tintColor: UIColor
    var maxLines = 6
    /// Picked mentions by their label, with each pill's colour
    var mentionColors: [String: UIColor] = [:]
    /// The pill colour for @room, @everyone and @all (none: not styled)
    var roomMentionColor: UIColor?
    let onPaste: ([NSItemProvider]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> PastingTextView {
        let view = PastingTextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.isScrollEnabled = false
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.onPasteItems = { providers in context.coordinator.parent.onPaste(providers) }
        view.addSubview(view.placeholderLabel)
        return view
    }

    func updateUIView(_ view: PastingTextView, context: Context) {
        context.coordinator.parent = self
        // Setting these restyles the whole text, so only when they change (the pills are redone below)
        let styleChanged = view.font != font || view.textColor != textColor
        if styleChanged {
            view.font = font
            view.textColor = textColor
        }
        let pillsChanged = context.coordinator.shownMentionColors != mentionColors
            || context.coordinator.shownRoomMentionColor != roomMentionColor
        view.tintColor = tintColor
        view.placeholderLabel.font = font
        view.placeholderLabel.textColor = placeholderColor
        view.placeholderLabel.text = placeholder
        view.accessibilityLabel = placeholder
        let length = (text as NSString).length
        if view.text != text {
            // Text set from outside: keep a cursor the parent set with it (formatting), otherwise
            // (a picked suggestion, an emoji) keep typing at the end, not where the cursor was
            // A cursor this view set itself that the parent hasn't caught up with yet wins over
            // the parent's older one, so two quick picks don't jump the cursor back
            let wanted = context.coordinator.pendingSelection ?? selection
            let cursorMoved = wanted != view.selectedRange
            view.text = text
            stylePills(view)
            let range = cursorMoved && wanted.location + wanted.length <= length
                ? wanted : NSRange(location: length, length: 0)
            view.selectedRange = range
            if range != selection {
                context.coordinator.pendingSelection = range
                DispatchQueue.main.async {
                    guard context.coordinator.pendingSelection == range else { return }
                    context.coordinator.pendingSelection = nil
                    context.coordinator.parent.selection = range
                }
            }
        } else {
            if styleChanged || pillsChanged { stylePills(view) }
            if context.coordinator.pendingSelection == nil,
               view.selectedRange != selection, selection.location + selection.length <= length {
                view.selectedRange = selection
            }
        }
        context.coordinator.shownMentionColors = mentionColors
        context.coordinator.shownRoomMentionColor = roomMentionColor
        view.placeholderLabel.isHidden = !text.isEmpty
        // Only when the parent changed its mind: right after a tap the view already has the
        // cursor while `isFocused` is still false, and acting on that would close the keyboard
        if isFocused != context.coordinator.requestedFocus {
            context.coordinator.requestedFocus = isFocused
            guard isFocused != view.isFirstResponder else { return }
            let coordinator = context.coordinator
            DispatchQueue.main.async {
                if coordinator.requestedFocus { view.becomeFirstResponder() } else { view.resignFirstResponder() }
            }
        }
    }

    /// Styles mentions as pills, like in sent messages (not while the keyboard is composing text)
    func stylePills(_ view: UITextView) {
        guard view.markedTextRange == nil else { return }
        let selected = view.selectedRange
        Self.stylePills(view.textStorage, mentionColors: mentionColors, roomMentionColor: roomMentionColor,
                        font: font, color: textColor)
        view.selectedRange = selected
        view.typingAttributes = [.font: font, .foregroundColor: textColor]
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: PastingTextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 300
        let fitting = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        let maxHeight = ceil(font.lineHeight * CGFloat(maxLines))
        let height = min(max(fitting, ceil(font.lineHeight)), maxHeight)
        let scrolls = fitting > maxHeight
        if view.isScrollEnabled != scrolls {
            DispatchQueue.main.async { view.isScrollEnabled = scrolls }
        }
        return CGSize(width: width, height: height)
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextView
        var requestedFocus = false
        var pendingSelection: NSRange?
        var shownMentionColors: [String: UIColor] = [:]
        var shownRoomMentionColor: UIColor?
        init(_ parent: ComposerTextView) { self.parent = parent }

        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            parent.stylePills(view)
            (view as? PastingTextView)?.placeholderLabel.isHidden = !view.text.isEmpty
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            if pendingSelection != nil, pendingSelection != view.selectedRange { pendingSelection = nil }
            if parent.selection != view.selectedRange { parent.selection = view.selectedRange }
        }

        func textViewDidBeginEditing(_ view: UITextView) {
            if !parent.isFocused { parent.isFocused = true }
        }

        func textViewDidEndEditing(_ view: UITextView) {
            if parent.isFocused { parent.isFocused = false }
        }
    }
}

extension ComposerTextView {
    static func stylePills(_ storage: NSMutableAttributedString, mentionColors: [String: UIColor],
                           roomMentionColor: UIColor?, font: UIFont, color: UIColor) {
        let string = storage.string
        let ns = string as NSString
        let all = NSRange(location: 0, length: ns.length)
        storage.beginEditing()
        defer { storage.endEditing() }
        storage.removeAttribute(.backgroundColor, range: all)
        storage.addAttributes([.font: font, .foregroundColor: color], range: all)
        guard !mentionColors.isEmpty || roomMentionColor != nil else { return }
        let bold = font.fontDescriptor.withSymbolicTraits(.traitBold).map { UIFont(descriptor: $0, size: font.pointSize) } ?? font
        var taken = IndexSet()
        func pill(_ range: NSRange, _ pillColor: UIColor, alpha: CGFloat) {
            guard !taken.intersects(integersIn: range.location..<(range.location + range.length)) else { return }
            taken.insert(integersIn: range.location..<(range.location + range.length))
            storage.addAttributes([.font: bold, .foregroundColor: pillColor,
                                   .backgroundColor: pillColor.withAlphaComponent(alpha)], range: range)
        }
        // Longest first, so "@Ann" doesn't match inside "@Anna"
        for (label, pillColor) in mentionColors.sorted(by: { $0.key.count > $1.key.count }) where !label.isEmpty {
            var search = all
            while true {
                let found = ns.range(of: label, range: search)
                guard found.location != NSNotFound else { break }
                pill(found, pillColor, alpha: 0.18)
                search = NSRange(location: found.upperBound, length: ns.length - found.upperBound)
            }
        }
        if let roomMentionColor {
            for match in string.matches(of: RoomMention.pattern) {
                pill(NSRange(match.output.1.startIndex..<match.output.1.endIndex, in: string), roomMentionColor, alpha: 0.16)
            }
        }
    }
}

final class PastingTextView: UITextView {
    var onPasteItems: (([NSItemProvider]) -> Void)?
    let placeholderLabel = UILabel()

    private static let mediaTypes: [UTType] = [.image, .movie, .fileURL, .pdf]

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers:
            [UTType.plainText, .text, .url, .image, .movie, .fileURL, .pdf].map(\.identifier))
        placeholderLabel.numberOfLines = 1
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeholderLabel.frame = CGRect(x: 0, y: 0, width: bounds.width, height: font?.lineHeight ?? 20)
    }

    private func hasMedia(_ providers: [NSItemProvider]) -> Bool {
        providers.contains { provider in
            Self.mediaTypes.contains { provider.hasItemConformingToTypeIdentifier($0.identifier) }
                && !provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
        }
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), UIPasteboard.general.hasImages { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        let providers = UIPasteboard.general.itemProviders
        if UIPasteboard.general.hasImages || hasMedia(providers) {
            onPasteItems?(providers)
        } else if !linkSelection(with: UIPasteboard.general.string ?? UIPasteboard.general.url?.absoluteString ?? "") {
            super.paste(sender)
        }
    }

    override func paste(itemProviders: [NSItemProvider]) {
        if hasMedia(itemProviders) {
            onPasteItems?(itemProviders)
        } else if selectedRange.length > 0, itemProviders.count == 1,
                  itemProviders[0].canLoadObject(ofClass: NSString.self) {
            let range = selectedRange
            _ = itemProviders[0].loadObject(ofClass: NSString.self) { [weak self] pasted, _ in
                let text = (pasted as? NSString).map { $0 as String } ?? ""
                DispatchQueue.main.async {
                    guard let self else { return }
                    if self.selectedRange != range || !self.linkSelection(with: text) {
                        self.pasteAsText(itemProviders)
                    }
                }
            }
        } else {
            super.paste(itemProviders: itemProviders)
        }
    }

    private func pasteAsText(_ itemProviders: [NSItemProvider]) {
        super.paste(itemProviders: itemProviders)
    }

    /// A link pasted over selected text makes a Markdown link; false (nothing changed) when that doesn't apply
    private func linkSelection(with pasted: String) -> Bool {
        guard selectedRange.length > 0, let range = selectedTextRange,
              let link = Self.markdownLink(label: (text as NSString).substring(with: selectedRange), url: pasted)
        else { return false }
        replace(range, withText: link)
        return true
    }

    /// `[label](url)` when `url` is a web link and `label` is plain text on one line (not a link itself)
    static func markdownLink(label: String, url: String) -> String? {
        let url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isLinkURL(url), !label.trimmingCharacters(in: .whitespaces).isEmpty,
              !isLinkURL(label.trimmingCharacters(in: .whitespaces)),
              !label.contains(where: { $0 == "[" || $0 == "]" || $0.isNewline })
        else { return nil }
        return "[\(label)](\(url))"
    }

    private static func isLinkURL(_ text: String) -> Bool {
        text.range(of: #"^https?://[^\s<>"()]+$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }
}
