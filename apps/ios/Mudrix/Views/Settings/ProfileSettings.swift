import MudrixCore
import PhotosUI
import SwiftUI

/// How others see you: avatar, status, display name, banner and About me
struct ProfileSettings: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    @State private var displayName = ""
    @State private var savingName = false
    @State private var pickingAvatar = false
    @State private var avatarPhoto: PhotosPickerItem?
    @State private var confirmRemoveAvatar = false
    @State private var status: (String, Bool)?
    @State private var editingStatus = false
    @State private var statusEmoji = ""

    var body: some View {
        SettingsPage(title: "settings.profile.title") {
            Section {
                ProfileCard(
                    statusEmoji: statusEmoji,
                    onAvatar: { pickingAvatar = true },
                    onRemoveAvatar: session.avatarUrl == nil ? nil : { confirmRemoveAvatar = true },
                    onStatus: { editingStatus = true }
                )
            }

            SettingsSection {
                VStack(alignment: .leading, spacing: WZ.Space.space3) {
                    Text(String(localized: "settings.account.displayName"))
                        .font(.wizard(WZ.FontSize.sm, .semibold))
                        .foregroundStyle(theme.textMuted)
                    TextField("", text: $displayName,
                              prompt: Text(String(localized: "settings.account.displayNamePlaceholder")).foregroundColor(theme.textMuted))
                        .wizardField()
                    Button(savingName ? "…" : String(localized: "common.save")) {
                        Task {
                            savingName = true
                            await run { try await session.setDisplayName(displayName.trimmingCharacters(in: .whitespaces)) }
                            savingName = false
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(savingName || displayName.trimmingCharacters(in: .whitespaces).isEmpty
                              || displayName == session.displayName)
                }
                BannerSection { status = ($0, true) }
            }

            AboutMeSection()

            if let status { StatusText(text: status.0, isError: status.1) }
        }
        .sheet(isPresented: $editingStatus, onDismiss: { Task { await loadStatusEmoji() } }) { CustomStatusSheet() }
        .task { await loadStatusEmoji() }
        .photosPicker(isPresented: $pickingAvatar, selection: $avatarPhoto, matching: .images)
        .confirmationDialog(String(localized: "common.removeAvatarConfirm"), isPresented: $confirmRemoveAvatar, titleVisibility: .visible) {
            Button(String(localized: "common.removeAvatar"), role: .destructive) {
                Task { await run { try await session.removeAvatar() } }
            }
        }
        .onAppear { displayName = session.displayName ?? "" }
        .onChange(of: avatarPhoto) { _, item in
            guard let item else { return }
            Task {
                await run {
                    guard let data = try await item.loadTransferable(type: Data.self),
                          let jpeg = AnimatedImage.image(from: data, animated: false)?
                            .jpegData(compressionQuality: 0.85) else { return }
                    try await session.setAvatar(jpeg, mimeType: "image/jpeg")
                }
                avatarPhoto = nil
            }
        }
    }

    private func loadStatusEmoji() async {
        guard let client = session.client, let userId = session.userId else { return }
        statusEmoji = await StatusFields.readEmoji(client: client, userId: userId)
    }

    private func run(_ work: () async throws -> Void) async {
        status = nil
        do {
            try await work()
        } catch {
            status = ("\(error.localizedDescription)", true)
        }
    }
}

/// The avatar with its edit menu, the status bubble, the name and the Matrix ID
private struct ProfileCard: View {
    let statusEmoji: String
    let onAvatar: () -> Void
    let onRemoveAvatar: (() -> Void)?
    let onStatus: () -> Void

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    private let avatarSize = WZ.SizeAvatar.xxl

    var body: some View {
        let name = session.displayName ?? session.userId ?? ""
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            HStack(alignment: .center, spacing: WZ.Space.space3) {
                Menu {
                    Button(action: onAvatar) { Label(menu: String(localized: "settings.profile.changeAvatar"), icon: "ph-image-regular") }
                    if let onRemoveAvatar {
                        Button(role: .destructive, action: onRemoveAvatar) {
                            Label(menu: String(localized: "common.removeAvatar"), icon: "ph-trash-regular", destructive: true)
                        }
                    }
                } label: {
                    AvatarView(name: name, url: session.avatarUrl, id: session.userId, size: avatarSize)
                        .overlay(alignment: .bottomTrailing) { editBadge }
                }
                .accessibilityLabel(String(localized: "settings.profile.changeAvatar"))
                statusBubble
            }

            VStack(alignment: .leading, spacing: WZ.Space.space1) {
                Text(name)
                    .font(.wizard(WZ.FontSize.xxl, .semibold))
                    .foregroundStyle(theme.textPrimary)
                HStack(spacing: WZ.Space.space3) {
                    Text(session.userId ?? "")
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                        .truncationMode(.middle)
                        .sensitive()
                    Button {
                        copyToClipboard(session.userId ?? "")
                    } label: {
                        Image("ph-copy-regular").font(.system(size: WZ.SizeIcon.xs))
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(theme.control)
                    .accessibilityLabel(String(localized: "common.copy"))
                }
            }
            .lineLimit(1)
        }
        .padding(.vertical, WZ.Space.space4)
    }

    private var editBadge: some View {
        Image("ph-pencil-simple-fill")
            .font(.system(size: WZ.SizeIcon.xs))
            .foregroundStyle(.white)
            .frame(width: WZ.Space.space9, height: WZ.Space.space9)
            .background(Color.black.opacity(0.55), in: Circle())
    }

    private var statusBubble: some View {
        let text = session.customStatus.map { StatusEmoji.join(statusEmoji, $0.text) }
        let emojiOnly = StatusEmoji.isEmojiOnly(text)
        return Button(action: onStatus) {
            Group {
                if let text {
                    Text(text)
                        .font(emojiOnly ? .system(size: 26) : .wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textPrimary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                } else {
                    HStack(spacing: WZ.Space.space2) {
                        Image("ph-plus-circle-fill").font(.system(size: WZ.SizeIcon.xs))
                        Text(String(localized: "status.addStatus")).italic()
                    }
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                }
            }
            .padding(.leading, StatusBubble.tail + WZ.Space.space4)
            .padding(.trailing, WZ.Space.space5)
            .padding(.vertical, emojiOnly ? WZ.Space.space1 : WZ.Space.space3)
            .background {
                StatusBubble().fill(theme.bgSecondary)
                StatusBubble().stroke(theme.border, lineWidth: 1)
            }
        }
        .buttonStyle(.borderless)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A speech bubble pointing at the avatar
private struct StatusBubble: Shape {
    static let tail: CGFloat = 5

    func path(in rect: CGRect) -> Path {
        let tail = Self.tail
        let body = CGRect(x: rect.minX + tail, y: rect.minY, width: rect.width - tail, height: rect.height)
        let left = min(10, body.height / 2)
        let right = min(16, body.height / 2)
        let half: CGFloat = 4.5
        var path = Path()
        path.move(to: CGPoint(x: body.minX + left, y: body.minY))
        path.addLine(to: CGPoint(x: body.maxX - right, y: body.minY))
        path.addArc(tangent1End: CGPoint(x: body.maxX, y: body.minY), tangent2End: CGPoint(x: body.maxX, y: body.minY + right), radius: right)
        path.addLine(to: CGPoint(x: body.maxX, y: body.maxY - right))
        path.addArc(tangent1End: CGPoint(x: body.maxX, y: body.maxY), tangent2End: CGPoint(x: body.maxX - right, y: body.maxY), radius: right)
        path.addLine(to: CGPoint(x: body.minX + left, y: body.maxY))
        path.addArc(tangent1End: CGPoint(x: body.minX, y: body.maxY), tangent2End: CGPoint(x: body.minX, y: body.maxY - left), radius: left)
        path.addLine(to: CGPoint(x: body.minX, y: body.midY + half))
        path.addLine(to: CGPoint(x: rect.minX, y: body.midY))
        path.addLine(to: CGPoint(x: body.minX, y: body.midY - half))
        path.addLine(to: CGPoint(x: body.minX, y: body.minY + left))
        path.addArc(tangent1End: CGPoint(x: body.minX, y: body.minY), tangent2End: CGPoint(x: body.minX + left, y: body.minY), radius: left)
        path.closeSubpath()
        return path
    }
}
