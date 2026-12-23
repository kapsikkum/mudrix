import SwiftUI

/// Which server the account is on: one quiet row, or an address box with the popular servers one
/// tap away. The web's `ServerPicker`.
struct ServerPicker: View {
    @ObservedObject var server: HomeserverModel
    let label: LocalizedStringKey
    @Binding var isOpen: Bool
    var focus: FocusState<LoginField?>.Binding
    /// Return was pressed in the address box
    var onAddressEntered: () -> Void = {}

    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space3) {
            if isOpen { editor } else { row }
        }
        .onChange(of: server.answer) { _, answer in
            guard isOpen, answer != nil else { return }
            AccessibilityNotification.Announcement("\(server.host): \(statusText)").post()
        }
    }

    private var row: some View {
        Group {
            AuthLabel(label)
            HStack(spacing: WZ.Space.space5) {
                Icon("globe-simple", size: WZ.SizeIcon.md)
                    .foregroundStyle(theme.textMuted)
                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                    Text(server.host.isEmpty ? String(localized: "welcome.serverNone") : server.host)
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    status
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button { setOpen(true) } label: {
                    HStack(spacing: WZ.Space.space3) {
                        Icon("pencil-simple", size: WZ.SizeIcon.md)
                        Text("welcome.serverChange")
                    }
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.accent)
                    .padding(.horizontal, WZ.Space.space6)
                    .frame(minHeight: WZ.Space.space11)
                    .background(theme.accent.opacity(0.15), in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(server.host.isEmpty
                    ? String(localized: "welcome.serverChange")
                    : L10n.format("welcome.serverChangeLabel", server.host))
            }
            .padding(.leading, WZ.Space.space5)
            .padding(.trailing, WZ.Space.space4)
            .padding(.vertical, WZ.Space.space4)
            .authBox()
            // The whole row opens it, not only the button
            .contentShape(Rectangle())
            .onTapGesture { setOpen(true) }
        }
    }

    private var editor: some View {
        Group {
            HStack {
                AuthLabel("welcome.serverAddress")
                Spacer()
                Button("welcome.serverDone") { setOpen(false) }
                    .font(.wizard(WZ.FontSize.sm, .semibold))
                    .foregroundStyle(theme.accent)
            }
            HStack(spacing: WZ.Space.space4) {
                Icon("globe-simple", size: WZ.SizeIcon.md)
                    .foregroundStyle(theme.textMuted)
                TextField("", text: Binding(get: { server.input }, set: server.type),
                          prompt: Text("welcome.serverPlaceholder").foregroundColor(theme.textMuted))
                    .textFieldStyle(.plain)
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textPrimary)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused(focus, equals: .server)
                    .accessibilityLabel(Text("welcome.serverAddress"))
                    .onSubmit {
                        guard !server.address.isEmpty else { return }
                        setOpen(false)
                        onAddressEntered()
                    }
                if !server.input.isEmpty {
                    Button {
                        server.type("")
                        focus.wrappedValue = .server
                    } label: {
                        Icon("x-circle", size: WZ.SizeIcon.md)
                            .foregroundStyle(theme.textMuted)
                            .frame(width: WZ.SizeControl.lg, height: WZ.SizeControl.lg)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("common.clear"))
                }
            }
            .padding(.leading, WZ.Space.space5)
            .frame(minHeight: WZ.Space.space11)
            .authBox(isFocused: focus.wrappedValue == .server, isWrong: hasFailed)
            status
            ScrollView(.horizontal) {
                HStack(spacing: WZ.Space.space3) {
                    ForEach(HomeserverAddress.popular, id: \.self, content: preset)
                }
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text("welcome.serverPopular"))
        }
    }

    private func preset(_ name: String) -> some View {
        let isChosen = server.host == name
        return Button { server.pick(name) } label: {
            Text(name)
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textPrimary)
                .padding(.horizontal, WZ.Space.space5)
                .frame(minHeight: WZ.SizeControl.md)
                .background(isChosen ? theme.accent.opacity(0.15) : theme.fill, in: Capsule())
                .overlay { Capsule().strokeBorder(isChosen ? theme.accent : theme.border, lineWidth: WZ.BorderWidth.thin) }
                .frame(minHeight: WZ.SizeControl.lg)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }

    private func setOpen(_ open: Bool) {
        withAnimation(.easeOut(duration: WZ.MotionDuration.fast)) { isOpen = open }
        focus.wrappedValue = open ? .server : nil
    }

    // MARK: The line under the address

    private var status: some View {
        HStack(spacing: WZ.Space.space3) {
            if server.checking {
                ProgressView().controlSize(.mini)
            } else if server.answer != nil {
                Circle().fill(statusColor).frame(width: WZ.Space.space4, height: WZ.Space.space4)
            }
            Text(statusText)
                .foregroundStyle(statusColor)
                .lineLimit(1)
            if server.answer == .unreachable {
                Button("welcome.serverRetry") { server.retry() }
                    .foregroundStyle(theme.accent)
                    .fixedSize()
            }
        }
        .font(.wizard(WZ.FontSize.sm))
        .frame(minHeight: WZ.SizeIcon.md)
    }

    private var hasFailed: Bool { server.answer == .notMatrix || server.answer == .unreachable }

    private var statusColor: Color {
        if hasFailed { return theme.error }
        return server.answer == nil ? theme.textMuted : theme.success
    }

    private var statusText: String {
        switch server.answer {
        case .notMatrix?: return String(localized: "welcome.serverNotFound")
        case .unreachable?: return String(localized: "welcome.serverNoAnswer")
        case .found(let found)?:
            let software = [found.info.software?.name, found.info.software?.version]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
            return software.isEmpty
                ? String(localized: "welcome.serverDetectedPlain")
                : L10n.format("welcome.serverDetected", software)
        case nil:
            if server.address.isEmpty { return String(localized: "welcome.serverEmpty") }
            return server.isComplete ? String(localized: "welcome.serverChecking") : String(localized: "welcome.serverIncomplete")
        }
    }
}
