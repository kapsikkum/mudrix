import MudrixCore
import PhotosUI
import SwiftUI

/// Edits a room's or space's name, topic (Markdown) and picture; nothing is saved until Save
struct RoomEditView: View {
    let roomId: String
    let displayName: String
    let avatarUrl: String?
    var cornerRadius: CGFloat?
    let originalName: String
    let originalTopic: String
    let canEditName: Bool
    let canEditTopic: Bool
    let canEditAvatar: Bool
    var resetAvatarConfirm: String?
    /// False when the shown picture is not the room's own (a DM showing its partner's)
    var hasOwnAvatar = true
    let onSaved: () async -> Void

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme
    @State private var name = ""
    @State private var topic = ""
    @State private var photo: PhotosPickerItem?
    @State private var pickingPhoto = false
    @State private var newAvatar: (data: Data, preview: UIImage)?
    @State private var removeAvatar = false
    @State private var confirmResetAvatar = false
    @State private var saving = false
    @State private var error: String?
    @State private var previewTopic = false
    @State private var topicPreview: [RichBlock] = []

    private var removeAvatarKey: String {
        resetAvatarConfirm != nil ? "room.settings.general.resetAvatar" : "common.removeAvatar"
    }

    private var hasChanges: Bool {
        name != originalName || topic != originalTopic || newAvatar != nil || removeAvatar
    }

    var body: some View {
        NavigationStack {
            ThemedForm {
                Section {
                    avatar
                        .frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                }
                if canEditName {
                    Section(String(localized: "common.name")) {
                        TextField(String(localized: "common.name"), text: $name)
                            .foregroundStyle(theme.textPrimary)
                    }
                }
                if canEditTopic {
                    Section(String(localized: "room.topic")) {
                        Picker(String(localized: "room.topic"), selection: $previewTopic) {
                            Text(String(localized: "common.edit")).tag(false)
                            Text(String(localized: "room.topicPreview")).tag(true)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        if previewTopic {
                            if topic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Text(String(localized: "room.topicPlaceholder"))
                                    .font(.wizard(WZ.FontSize.md))
                                    .foregroundStyle(theme.textMuted)
                            } else {
                                RoomTopicView(blocks: topicPreview, alignment: .leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        } else {
                            TextField(String(localized: "room.topicPlaceholder"), text: $topic, axis: .vertical)
                                .lineLimit(1...6)
                                .foregroundStyle(theme.textPrimary)
                        }
                    }
                    .task(id: previewTopic ? topic : nil) {
                        guard previewTopic, let client = session.client else { return }
                        topicPreview = (try? await client.topicPreview(markdown: topic)) ?? []
                    }
                }
                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                }
            }
            .tint(theme.control)
            .disabled(saving)
            .navigationTitle(String(localized: "common.edit"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "common.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView().tint(theme.textMuted)
                    } else {
                        Button(String(localized: "common.save")) { Task { await save() } }
                            .disabled(!hasChanges)
                    }
                }
            }
            .confirmationDialog(resetAvatarConfirm ?? String(localized: "common.removeAvatarConfirm"),
                                isPresented: $confirmResetAvatar, titleVisibility: .visible) {
                Button(String(localized: String.LocalizationValue(removeAvatarKey)), role: .destructive) {
                    removeAvatar = true
                    newAvatar = nil
                }
            }
            .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
            .onChange(of: photo) { _, item in
                guard let item else { return }
                Task { await pick(item) }
            }
        }
        .interactiveDismissDisabled(hasChanges)
        .onAppear {
            name = originalName
            topic = originalTopic
        }
    }

    @ViewBuilder
    private var avatar: some View {
        let size = WZ.SizeAvatar.xl
        let picture = Group {
            if let preview = newAvatar?.preview {
                Image(uiImage: preview)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipShape(RoundedRectangle(cornerRadius: cornerRadius ?? size / 2))
            } else {
                AvatarView(name: displayName, url: removeAvatar ? nil : avatarUrl, id: roomId, size: size, cornerRadius: cornerRadius, initial: true)
            }
        }
        if canEditAvatar {
            let hasSaved = avatarUrl != nil && hasOwnAvatar && !removeAvatar
            Menu {
                Button { pickingPhoto = true } label: {
                    Label(menu: String(localized: "settings.profile.changeAvatar"), icon: "ph-image-regular")
                }
                if newAvatar != nil || hasSaved {
                    Button(role: .destructive) {
                        if hasSaved { confirmResetAvatar = true } else { newAvatar = nil }
                    } label: {
                        Label(menu: String(localized: String.LocalizationValue(removeAvatarKey)), icon: "ph-trash-regular", destructive: true)
                    }
                }
            } label: {
                picture.overlay(alignment: .topTrailing) { AvatarEditBadge() }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "room.info.changePicture"))
        } else {
            picture
        }
    }

    private func pick(_ item: PhotosPickerItem) async {
        defer { photo = nil }
        guard let data = try? await item.loadTransferable(type: Data.self),
              let image = AnimatedImage.image(from: data, animated: false),
              let thumb = image.preparingThumbnail(of: CGSize(width: WZ.SizeDialog.md, height: WZ.SizeDialog.md * image.size.height / max(image.size.width, 1))),
              let jpeg = thumb.jpegData(compressionQuality: 0.85) else { return }
        newAvatar = (jpeg, thumb)
        removeAvatar = false
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            let client = try session.requireClient
            if name != originalName { try await client.setRoomName(roomId: roomId, name: name) }
            if topic != originalTopic { try await client.setRoomTopicMarkdown(roomId: roomId, topic: topic) }
            if let newAvatar {
                try await client.setRoomAvatar(roomId: roomId, data: newAvatar.data, mimetype: "image/jpeg")
            } else if removeAvatar {
                try await client.removeRoomAvatar(roomId: roomId)
            }
            try? await Task.sleep(for: .milliseconds(500))
            await onSaved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// A room's or space's topic drawn from its formatted blocks
struct RoomTopicView: View {
    let blocks: [RichBlock]
    var alignment: HorizontalAlignment = .center
    @Environment(\.theme) private var theme

    var body: some View {
        RichBlocksView(blocks: blocks,
                       style: RichStyle(mentions: [], revealSpoilers: true, prettifyLinks: false, scale: 1, theme: theme),
                       alignment: alignment)
            .font(.wizard(WZ.FontSize.md))
            .foregroundStyle(theme.textPrimary)
            .tint(theme.linkColor)
            .multilineTextAlignment(alignment == .center ? .center : .leading)
            .padding(.top, alignment == .center ? WZ.Space.space2 : 0)
    }
}

/// The pencil badge on a picture that can be changed
struct AvatarEditBadge: View {
    var body: some View {
        Image("ph-pencil-simple-fill")
            .font(.system(size: WZ.SizeIcon.xs))
            .foregroundStyle(.white)
            .frame(width: WZ.Space.space9, height: WZ.Space.space9)
            .background(Color.black.opacity(0.55), in: Circle())
    }
}
