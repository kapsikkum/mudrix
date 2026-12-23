import SwiftUI

/// The boxes of the sign-in page, for moving the keyboard between them
enum LoginField: Hashable {
    case server, username, password, email, newPassword, confirmPassword
}

/// A labelled box with a line under it for a hint or what is wrong; the web's `AuthField`
struct AuthField<Hint: View>: View {
    let label: LocalizedStringKey
    let field: LoginField
    @Binding var text: String
    var focus: FocusState<LoginField?>.Binding
    var prompt: LocalizedStringKey?
    var isSecret = false
    var contentType: UITextContentType?
    var keyboard = UIKeyboardType.default
    var submitLabel = SubmitLabel.next
    var error: String?
    var onSubmit: () -> Void = {}
    @ViewBuilder var hint: () -> Hint

    @Environment(\.theme) private var theme
    @State private var revealed = false

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space3) {
            AuthLabel(label)
            HStack(spacing: WZ.Space.space0) {
                box
                    .textFieldStyle(.plain)
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textPrimary)
                    .textContentType(contentType)
                    .keyboardType(keyboard)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(submitLabel)
                    .focused(focus, equals: field)
                    .onSubmit(onSubmit)
                    .accessibilityLabel(Text(label))
                    .accessibilityHint(error ?? "")
                    .padding(.leading, WZ.Space.space5)
                    .padding(.trailing, isSecret ? WZ.Space.space0 : WZ.Space.space5)
                    .frame(minHeight: WZ.Space.space11)
                    .contentShape(Rectangle())
                    .onTapGesture { focus.wrappedValue = field }
                if isSecret { revealButton }
            }
            .authBox(isFocused: focus.wrappedValue == field, isWrong: error != nil)
            Group {
                if let error {
                    Text(error).foregroundStyle(theme.error)
                } else {
                    hint().foregroundStyle(theme.textMuted)
                }
            }
            .font(.wizard(WZ.FontSize.sm))
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var box: some View {
        let placeholder = prompt.map { Text($0).foregroundColor(theme.textMuted) }
        if isSecret && !revealed {
            SecureField("", text: $text, prompt: placeholder)
        } else {
            TextField("", text: $text, prompt: placeholder)
        }
    }

    private var revealButton: some View {
        Button {
            let typing = focus.wrappedValue == field
            revealed.toggle()
            // The box is a new one now, so the keyboard has to be handed over
            if typing { DispatchQueue.main.async { focus.wrappedValue = field } }
        } label: {
            Icon(revealed ? "eye-slash" : "eye", size: WZ.SizeIcon.md)
                .foregroundStyle(theme.textMuted)
                .frame(width: WZ.Space.space11, height: WZ.Space.space11)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(revealed ? String(localized: "common.hide") : String(localized: "common.show"))
    }
}

extension AuthField where Hint == EmptyView {
    init(label: LocalizedStringKey, field: LoginField, text: Binding<String>, focus: FocusState<LoginField?>.Binding,
         prompt: LocalizedStringKey? = nil, isSecret: Bool = false, contentType: UITextContentType? = nil,
         keyboard: UIKeyboardType = .default, submitLabel: SubmitLabel = .next, error: String? = nil,
         onSubmit: @escaping () -> Void = {}) {
        self.init(label: label, field: field, text: text, focus: focus, prompt: prompt, isSecret: isSecret,
                  contentType: contentType, keyboard: keyboard, submitLabel: submitLabel, error: error,
                  onSubmit: onSubmit) { EmptyView() }
    }
}

struct AuthLabel: View {
    let text: LocalizedStringKey
    @Environment(\.theme) private var theme

    init(_ text: LocalizedStringKey) { self.text = text }

    var body: some View {
        Text(text)
            .font(.wizard(WZ.FontSize.sm, .semibold))
            .foregroundStyle(theme.textMuted)
    }
}

private struct AuthBox: ViewModifier {
    let isFocused: Bool
    let isWrong: Bool
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous)
        content
            .background(theme.fill, in: shape)
            .overlay {
                shape.strokeBorder(isWrong ? theme.error : isFocused ? theme.accent : theme.border,
                                   lineWidth: isFocused ? WZ.BorderWidth.focus : WZ.BorderWidth.thin)
            }
            .animation(.easeOut(duration: WZ.MotionDuration.fast), value: isFocused)
    }
}

extension View {
    /// The outline shared by the boxes and the server row of the sign-in page
    func authBox(isFocused: Bool = false, isWrong: Bool = false) -> some View {
        modifier(AuthBox(isFocused: isFocused, isWrong: isWrong))
    }
}
