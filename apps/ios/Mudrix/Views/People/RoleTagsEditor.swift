import MudrixCore
import PhotosUI
import SwiftUI

// Editing a room's role tags (`in.cinny.room.power_level_tags`): names, colours and icons for power levels, which Cinny
// and Sable show too. A space can copy its roles into its rooms, and a room can copy them from a space it is in.

struct RoleTagDraft: Identifiable {
    let id = UUID()
    let isNew: Bool
    let level: Int?
    var name: String
    var color: String?
    var icon: String?
}

@MainActor
final class RoleTagsModel: ObservableObject {
    @Published var editing: RoleTagDraft?
    @Published var error: String?
    @Published var notice: String?
    @Published var busy = false
    @Published var parentSpaces: [String] = []
    @Published var pickingSpace = false
    @Published var copyFrom: String?
    @Published var confirmCopyToRooms = false
}

struct RoleTagsSections: View {
    let roomId: String
    let isSpace: Bool
    @ObservedObject var model: RoleTagsModel

    @ObservedObject private var roleStore = RoleTagStore.shared
    @Environment(\.theme) private var theme

    private var roles: RoleTags? { roleStore.rooms[roomId] }
    private var canEdit: Bool { roles?.canEdit ?? false }

    private var shownTags: [RoleTag] {
        guard let roles else { return [] }
        return roles.tags.filter { $0.level != nil || roles.hasCreators }
    }

    var body: some View {
        Section {
            if roles != nil {
                ForEach(shownTags, id: \.level) { tag in
                    Button { model.editing = draft(for: tag) } label: { row(tag) }
                        .disabled(!canEdit || model.busy)
                }
                if canEdit {
                    Button { model.editing = RoleTagDraft(isNew: true, level: nil, name: "") } label: {
                        Label(String(localized: "room.settings.roleTags.addRole"), image: "ph-plus-regular")
                            .foregroundStyle(theme.control)
                    }
                    .disabled(model.busy)
                }
                if canEdit && isSpace {
                    Button { model.confirmCopyToRooms = true } label: {
                        Label(String(localized: "room.settings.roleTags.copyToRooms"), image: "ph-copy-regular")
                            .foregroundStyle(theme.control)
                    }
                    .disabled(model.busy)
                }
                if canEdit && !isSpace && !model.parentSpaces.isEmpty {
                    Button {
                        if model.parentSpaces.count == 1 { model.copyFrom = model.parentSpaces[0] } else { model.pickingSpace = true }
                    } label: {
                        Label(String(localized: "room.settings.roleTags.copyFromSpace"), image: "ph-copy-regular")
                            .foregroundStyle(theme.control)
                    }
                    .disabled(model.busy)
                }
            } else {
                ProgressView().tint(theme.accent).frame(maxWidth: .infinity)
            }
        } header: {
            Text(String(localized: "room.settings.permissions.groups.roles")).settingsFootnote()
        } footer: {
            VStack(alignment: .leading, spacing: WZ.Space.space3) {
                Text(String(localized: "room.settings.roleTags.description"))
                if let roles, !roles.canEdit { Text(String(localized: "room.settings.roleTags.noPermission")) }
                if let notice = model.notice { Text(notice) }
                if let error = model.error { Text(error).foregroundStyle(theme.error) }
            }
            .settingsFootnote()
        }
    }

    private func row(_ tag: RoleTag) -> some View {
        let raw = tag.shownColor
        return HStack(spacing: WZ.Space.space4) {
            RoleIconView(icon: tag.icon, size: WZ.FontSize.lg)
            Text(verbatim: tag.label)
                .foregroundStyle(raw ?? theme.textPrimary)
                .lineLimit(1)
            Spacer(minLength: WZ.Space.space4)
            Text(tag.level.map(String.init) ?? String(localized: "room.settings.roleTags.founderLevel"))
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
            Circle()
                .fill(raw ?? .clear)
                .overlay(Circle().stroke(theme.border, lineWidth: WZ.BorderWidth.thin))
                .frame(width: WZ.SizeIcon.md, height: WZ.SizeIcon.md)
        }
        .contentShape(Rectangle())
    }

    private func draft(for tag: RoleTag) -> RoleTagDraft {
        RoleTagDraft(isNew: false, level: tag.level, name: tag.name ?? tag.label, color: tag.color, icon: tag.icon?.key)
    }
}

struct RoleTagsDialogs: ViewModifier {
    let roomId: String
    let isSpace: Bool
    @ObservedObject var model: RoleTagsModel

    @EnvironmentObject private var session: MatrixSession
    @ObservedObject private var roleStore = RoleTagStore.shared
    @Environment(\.theme) private var theme

    private var roles: RoleTags? { roleStore.rooms[roomId] }

    private var shownTags: [RoleTag] {
        guard let roles else { return [] }
        return roles.tags.filter { $0.level != nil || roles.hasCreators }
    }

    func body(content: Content) -> some View {
        content
            .task(id: isSpace) { await load() }
            .sheet(item: $model.editing) { draft in
                RoleTagEditor(draft: draft, roomId: roomId,
                              takenLevels: Set(shownTags.compactMap(\.level))) { change in await save([change]) }
            }
            .alert(String(localized: "room.settings.roleTags.copyToRoomsConfirm"), isPresented: $model.confirmCopyToRooms) {
                Button(String(localized: "room.settings.roleTags.copyToRooms")) { Task { await copyToRooms() } }
                Button(String(localized: "common.cancel"), role: .cancel) {}
            } message: {
                Text(String(localized: "room.settings.roleTags.copyToRoomsHint"))
            }
            .confirmationDialog(String(localized: "room.settings.roleTags.copyFromSpace"), isPresented: $model.pickingSpace, titleVisibility: .visible) {
                ForEach(model.parentSpaces, id: \.self) { spaceId in
                    Button(spaceName(spaceId)) { model.copyFrom = spaceId }
                }
                Button(String(localized: "common.cancel"), role: .cancel) {}
            }
            .alert(L10n.format("room.settings.roleTags.copyFromSpaceConfirm", spaceName(model.copyFrom ?? "")),
                   isPresented: Binding(get: { model.copyFrom != nil }, set: { if !$0 { model.copyFrom = nil } }),
                   presenting: model.copyFrom) { spaceId in
                Button(String(localized: "room.settings.roleTags.copyFromSpace")) { Task { await copyFromSpace(spaceId) } }
                Button(String(localized: "common.cancel"), role: .cancel) {}
            } message: { _ in
                Text(String(localized: "room.settings.roleTags.copyFromSpaceHint"))
            }
    }

    private func spaceName(_ spaceId: String) -> String {
        session.roomList?.space(id: spaceId)?.name ?? session.roomList?.room(id: spaceId)?.name ?? spaceId
    }

    private func load() async {
        await roleStore.refresh(roomId)
        guard !isSpace, let client = session.client else { return }
        model.parentSpaces = (try? await client.roleTagParentSpaces(roomId: roomId)) ?? []
    }

    private func save(_ changes: [RoleTagChange]) async -> String? {
        guard let roles, let client = session.client else { return nil }
        var all = changes
        if !roles.hasEvent {
            for tag in shownTags where !changes.contains(where: { $0.level == tag.level }) {
                all.append(RoleTagChange(level: tag.level, tag: RoleTagInput(name: tag.label, color: tag.color, icon: tag.icon?.key)))
            }
        }
        do {
            try await client.setRoleTags(roomId: roomId, changes: all)
            model.error = nil
            await roleStore.refresh(roomId)
            return nil
        } catch {
            return L10n.format("room.settings.roleTags.saveFailed", error.localizedDescription)
        }
    }

    private func copyToRooms() async {
        guard let client = session.client else { return }
        model.busy = true
        defer { model.busy = false }
        guard roles?.hasEvent == true else {
            model.notice = String(localized: "room.settings.roleTags.copyNothing")
            return
        }
        do {
            let result = try await client.copyRoleTagsToChildren(spaceId: roomId)
            model.error = nil
            model.notice = Self.summary(result)
        } catch {
            model.error = L10n.format("room.settings.roleTags.copyError", error.localizedDescription)
        }
    }

    private func copyFromSpace(_ spaceId: String) async {
        guard let client = session.client else { return }
        model.busy = true
        defer { model.busy = false }
        do {
            guard try await client.roomRoles(roomId: spaceId).hasEvent else {
                model.notice = String(localized: "room.settings.roleTags.copyNothing")
                return
            }
            let result = try await client.copyRoleTags(fromRoomId: spaceId, toRoomIds: [roomId])
            model.error = nil
            model.notice = result.updated.isEmpty ? Self.summary(result) : nil
            await roleStore.refresh(roomId)
        } catch {
            model.error = L10n.format("room.settings.roleTags.copyError", error.localizedDescription)
        }
    }

    private static func summary(_ result: RoleTagCopy) -> String {
        var lines = [L10n.plural("room.settings.roleTags.copyDone", count: result.updated.count, result.updated.count)]
        if !result.skipped.isEmpty {
            lines.append(L10n.plural("room.settings.roleTags.copySkipped", count: result.skipped.count, result.skipped.count))
        }
        if !result.failed.isEmpty {
            lines.append(L10n.plural("room.settings.roleTags.copyFailed", count: result.failed.count, result.failed.count))
        }
        return lines.joined(separator: "\n")
    }
}

private struct RoleTagEditor: View {
    @State var draft: RoleTagDraft
    let roomId: String
    let takenLevels: Set<Int>
    let onSave: (RoleTagChange) async -> String?

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @Environment(\.dismiss) private var dismiss
    @StateObject private var packStore = PacksStore()
    @State private var levelText = ""
    @State private var nameError: String?
    @State private var levelError: String?
    @State private var error: String?
    @State private var busy = false
    @State private var choosingEmoji = false
    @State private var photo: PhotosPickerItem?
    @State private var confirmRemove = false

    private static let maxName = 64

    /// Fixed colours, so a role looks the same whatever theme the person picking it uses
    private static let swatches = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899"]

    private var customColor: Binding<Color> {
        Binding(get: { draft.color.map { Color(hex: $0) } ?? theme.textMuted }, set: { draft.color = RoleEditSheet.hex($0) })
    }

    var body: some View {
        NavigationStack {
            ThemedForm {
                Section {
                    TextField(String(localized: "room.settings.roleTags.name"), text: $draft.name)
                        .onChange(of: draft.name) { _, name in
                            if name.count > Self.maxName { draft.name = String(name.prefix(Self.maxName)) }
                            nameError = nil
                        }
                    if let nameError { Text(nameError).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error) }
                } header: {
                    Text(String(localized: "room.settings.roleTags.name")).settingsFootnote()
                }
                Section {
                    if draft.isNew {
                        TextField(String(localized: "room.settings.roleTags.level"), text: $levelText)
                            .keyboardType(.numbersAndPunctuation)
                            .onChange(of: levelText) { levelError = nil }
                        if let levelError { Text(levelError).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error) }
                    } else {
                        Text(draft.level.map(String.init) ?? String(localized: "room.settings.roleTags.founderLevel"))
                            .foregroundStyle(theme.textMuted)
                    }
                } header: {
                    Text(String(localized: "room.settings.roleTags.level")).settingsFootnote()
                }
                Section {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: WZ.Space.space9), spacing: WZ.Space.space4)],
                              spacing: WZ.Space.space4) {
                        ForEach(Self.swatches, id: \.self) { hex in
                            Button { draft.color = hex } label: {
                                Circle()
                                    .fill(Color(hex: hex))
                                    .frame(width: WZ.Space.space8, height: WZ.Space.space8)
                                    .padding(WZ.Space.space1)
                                    .overlay(Circle().stroke(draft.color == hex ? theme.textPrimary : .clear,
                                                             lineWidth: WZ.BorderWidth.thick))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(hex)
                        }
                    }
                    .padding(.vertical, WZ.Space.space2)
                    ColorPicker(String(localized: "room.settings.roleTags.customColor"), selection: customColor, supportsOpacity: false)
                    Button { draft.color = nil } label: {
                        HStack {
                            Text(String(localized: "room.settings.roleTags.noColor"))
                            Spacer()
                            if draft.color == nil { Image("ph-check-bold") }
                        }
                    }
                } header: {
                    Text(String(localized: "room.settings.roleTags.color")).settingsFootnote()
                }
                Section {
                    HStack(spacing: WZ.Space.space4) {
                        if let icon = draft.icon {
                            RoleIconView(icon: RoleIcon(key: icon, isImage: icon.hasPrefix("mxc://")), size: WZ.SizeIcon.lg)
                        } else {
                            Image("ph-smiley-regular")
                                .resizable()
                                .frame(width: WZ.SizeIcon.lg, height: WZ.SizeIcon.lg)
                                .foregroundStyle(theme.textMuted)
                        }
                        Spacer()
                        Text(draft.name)
                            .foregroundStyle(draft.color.map { Color(hex: $0) } ?? theme.textPrimary)
                            .lineLimit(1)
                    }
                    Button { choosingEmoji = true } label: {
                        Label(String(localized: "room.settings.roleTags.chooseEmoji"), image: "ph-smiley-regular")
                    }
                    PhotosPicker(selection: $photo, matching: .images) {
                        Label(String(localized: "room.settings.roleTags.uploadImage"), image: "ph-image-regular")
                    }
                    if draft.icon != nil {
                        Button(role: .destructive) { draft.icon = nil } label: {
                            Label(String(localized: "room.settings.roleTags.removeIcon"), image: "ph-x-regular")
                                .foregroundStyle(theme.danger)
                        }
                    }
                } header: {
                    Text(String(localized: "room.settings.roleTags.icon")).settingsFootnote()
                }
                if !draft.isNew {
                    Section {
                        Button(role: .destructive) { confirmRemove = true } label: {
                            Label(String(localized: "room.settings.roleTags.removeRole"), image: "ph-trash-regular")
                                .foregroundStyle(theme.danger)
                        }
                    }
                    .tint(theme.danger)
                }
                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                }
            }
            .tint(theme.control)
            .disabled(busy)
            .navigationTitle(String(localized: draft.isNew ? "room.settings.roleTags.newRole" : "room.settings.roleTags.editRole"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "common.cancel")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "common.save")) { Task { await save() } }
                        .disabled(busy)
                }
            }
        }
        .sheet(isPresented: $choosingEmoji) {
            NavigationStack {
                EmojiGrid(packs: packStore.packs) { emoji, image in
                    draft.icon = image?.url ?? emoji
                    choosingEmoji = false
                }
                .background(theme.bgSecondary.ignoresSafeArea())
                .navigationTitle(String(localized: "room.settings.roleTags.chooseEmoji"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(String(localized: "common.cancel")) { choosingEmoji = false }
                    }
                }
            }
            .presentationDetents([.medium, .large])
        }
        .alert(L10n.format("room.settings.roleTags.removeConfirm", draft.name), isPresented: $confirmRemove) {
            Button(String(localized: "room.settings.roleTags.removeRole"), role: .destructive) { Task { await remove() } }
            Button(String(localized: "common.cancel"), role: .cancel) {}
        }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task { await upload(item) }
        }
        .task { await packStore.load(session: session, roomId: roomId) }
    }

    private func save() async {
        let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        nameError = name.isEmpty ? String(localized: "room.settings.roleTags.nameRequired") : nil
        var level = draft.level
        if draft.isNew {
            let parsed = Int(levelText.trimmingCharacters(in: .whitespaces))
            level = parsed
            if parsed == nil {
                levelError = String(localized: "room.settings.roleTags.levelInvalid")
            } else if let parsed, takenLevels.contains(parsed) {
                levelError = String(localized: "room.settings.roleTags.levelTaken")
            } else {
                levelError = nil
            }
        }
        guard nameError == nil, levelError == nil else { return }
        await submit(RoleTagChange(level: level, tag: RoleTagInput(name: name, color: draft.color, icon: draft.icon)))
    }

    private func remove() async {
        await submit(RoleTagChange(level: draft.level, tag: nil))
    }

    private func submit(_ change: RoleTagChange) async {
        busy = true
        defer { busy = false }
        if let failure = await onSave(change) {
            error = failure
        } else {
            dismiss()
        }
    }

    private func upload(_ item: PhotosPickerItem) async {
        defer { photo = nil }
        busy = true
        defer { busy = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else { return }
            let isGif = data.starts(with: [0x47, 0x49, 0x46])
            let payload = isGif ? data : (image.pngData() ?? data)
            draft.icon = try await session.uploadMedia(payload, mimeType: isGif ? "image/gif" : "image/png")
        } catch {
            self.error = error.localizedDescription
        }
    }
}
