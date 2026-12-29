import PhotosUI
import SwiftUI
import MudrixCore

/// Settings > Cosmetics: your own uploads, the show-packs switch, the built-in set and the packs the account is subscribed to
struct CosmeticSettings: View {
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    @State private var profile = ExtendedProfile()
    @State private var packs: [CosmeticPack] = []
    @State private var uploads: [CosmeticPackItem] = []
    @State private var uploadsUnreadable = false
    @State private var loading = true
    @State private var supported = true
    @State private var pickingPacks = false
    @State private var pickKind: CosmeticKind?
    @State private var pickingFile = false
    @State private var pickingPhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var deleting: CosmeticPackItem?
    @State private var renameItem: CosmeticPackItem?
    @State private var renaming = false
    @State private var renameText = ""
    @State private var error: String?

    var body: some View {
        SettingsPage(title: "settings.cosmetics.title") {
            SettingsSection(note: "settings.cosmetics.note") {
                ToggleRow(label: "settings.cosmetics.showPacks",
                          note: "settings.cosmetics.showPacksDescription",
                          isOn: $prefs.showCosmeticPacks)
                if !prefs.showCosmeticPacks {
                    Text(String(localized: "settings.cosmetics.packsOff"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
                if !supported {
                    Text(String(localized: "settings.account.extendedProfileUnsupported"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.textMuted)
                }
            }

            ForEach(CosmeticKind.allCases) { kind in
                SettingsSection(title: LocalizedStringKey(kind.titleKey)) {
                    uploadsGrid(kind)
                    grid(title: String(localized: "profile.cosmetics.builtin")) {
                        tile(label: String(localized: "profile.decoration.none"), selected: current(kind) == nil) {
                            Task { await choose(kind, value: nil) }
                        } art: {
                            Image("ph-x-regular")
                                .font(.system(size: WZ.SizeIcon.lg))
                                .foregroundStyle(.secondary)
                        }
                        ForEach(builtins(for: kind), id: \.self) { id in
                            tile(label: CosmeticPacks.label(of: id, kind: kind),
                                 selected: CosmeticPacks.storedId(current(kind)) == id) {
                                Task { await choose(kind, value: .string(id)) }
                            } art: {
                                CosmeticBuiltinPreview(id: id, kind: kind)
                            }
                        }
                    }
                    if prefs.showCosmeticPacks {
                        Text(String(localized: "settings.cosmetics.packs"))
                            .font(.wizard(WZ.FontSize.sm, .semibold))
                            .foregroundStyle(theme.textMuted)
                        // Plain text, never a spinner: the built-in tiles above are already usable.
                        if loading {
                            Text(String(localized: "common.loading"))
                                .font(.wizard(WZ.FontSize.sm))
                                .foregroundStyle(theme.textMuted)
                        } else if packs.isEmpty {
                            Text(String(localized: "settings.cosmetics.empty"))
                                .font(.wizard(WZ.FontSize.sm))
                                .foregroundStyle(theme.textMuted)
                        }
                        ForEach(Array(packs.enumerated()), id: \.offset) { _, pack in
                            let items = CosmeticPacks.items(of: pack, kind: kind)
                            if !items.isEmpty {
                                packGrid(pack, items: items)
                            }
                        }
                    }
                }
            }

            SettingsSection(note: "settings.cosmetics.hint") {
                if prefs.showCosmeticPacks {
                    Button { pickingPacks = true } label: {
                        Label(String(localized: "settings.emojisStickers.selectPacks"), image: "ph-star-regular")
                            .font(.wizard(WZ.FontSize.md, .semibold))
                            .foregroundStyle(theme.control)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                }
                if let error { StatusText(text: error) }
            }
        }
        .task { await loadProfile() }
        .task(id: prefs.showCosmeticPacks) { await load() }
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images, preferredItemEncoding: .current)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            guard let kind = pickKind else { return }
            Task { await upload(item, kind: kind) }
        }
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.image]) { result in
            guard let kind = pickKind, case .success(let url) = result else { return }
            Task { await upload(fileAt: url, kind: kind) }
        }
        .textEntryAlert("settings.cosmetics.renameTitle", isPresented: $renaming, text: $renameText, placeholder: "",
                        confirm: "common.save", capitalization: .sentences) { name in
            guard let item = renameItem else { return }
            Task { await rename(item, to: name) }
        }
        .confirmationDialog(deleting.map { L10n.format("settings.cosmetics.deleteTitle", $0.name) } ?? "",
                            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { item in
            Button(String(localized: "common.delete"), role: .destructive) { Task { await deleteUpload(item) } }
        } message: { _ in
            Text(String(localized: "settings.cosmetics.deleteBody"))
        }
        .sheet(isPresented: $pickingPacks, onDismiss: { Task { await load() } }) {
            CosmeticPacksSheet()
        }
    }

    /// Your own uploads of one kind, with the button to add one
    @ViewBuilder
    private func uploadsGrid(_ kind: CosmeticKind) -> some View {
        let items = uploads.filter { $0.kind == kind }
        HStack(spacing: WZ.Space.space4) {
            Text(String(localized: "profile.cosmetics.myUploads"))
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(theme.textMuted)
            Spacer(minLength: WZ.Space.space4)
            if supported {
                Menu {
                    Button { pick(kind, photo: true) } label: {
                        Label(menu: String(localized: "timeline.photo"), icon: "ph-images-regular")
                    }
                    Button { pick(kind, photo: false) } label: {
                        Label(menu: String(localized: "composer.file"), icon: "ph-file-regular")
                    }
                } label: {
                    Label(String(localized: uploadTitleKey(kind)), image: "ph-plus-circle-regular")
                        .font(.wizard(WZ.FontSize.md, .semibold))
                        .foregroundStyle(theme.control)
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
            }
        }
        if uploadsUnreadable {
            Text(String(localized: "settings.cosmetics.unreadable"))
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.error)
        } else if items.isEmpty {
            Text(L10n.format("settings.cosmetics.noUploads", CosmeticUpload.maxMegabytes(of: kind)))
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
        }
        if !items.isEmpty {
            grid {
                ForEach(items, id: \.shortcode) { item in
                    uploadTile(item)
                }
            }
        }
    }

    private func uploadTile(_ item: CosmeticPackItem) -> some View {
        let wearing = CosmeticUpload.isWearing(current(item.kind), url: item.url)
        return ZStack(alignment: .topTrailing) {
            tile(label: item.name, caption: wearing ? String(localized: "settings.cosmetics.wearing") : nil,
                 spoken: L10n.format(wearing ? "settings.cosmetics.takeOff" : "settings.cosmetics.wear", item.name),
                 selected: wearing) {
                Task { await wear(item) }
            } art: {
                CosmeticUploadPreview(item: item)
            }
            Menu { uploadActions(item) } label: {
                Image("ph-dots-three-bold")
                    .font(.system(size: WZ.SizeIcon.md))
                    .foregroundStyle(theme.textSecondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: "\(String(localized: "common.more")), \(item.name)"))
        }
        .contextMenu { uploadActions(item) }
    }

    @ViewBuilder
    private func uploadActions(_ item: CosmeticPackItem) -> some View {
        Button {
            renameItem = item
            renameText = item.name
            renaming = true
        } label: {
            Label(menu: String(localized: "settings.cosmetics.rename"), icon: "ph-pencil-simple-regular")
        }
        Button(role: .destructive) { deleting = item } label: {
            Label(menu: String(localized: "common.delete"), icon: "ph-trash-regular", destructive: true)
        }
    }

    @ViewBuilder
    private func packGrid(_ pack: CosmeticPack, items: [CosmeticPackItem]) -> some View {
        VStack(alignment: .leading, spacing: WZ.Space.space3) {
            Text(pack.displayName)
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(theme.textMuted)
            grid {
                ForEach(items, id: \.shortcode) { item in
                    tile(label: item.name, selected: CosmeticPacks.storedId(current(item.kind)) == item.url) {
                        Task { await choose(item.kind, item: item) }
                    } art: {
                        CosmeticItemPreview(item: item)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func grid<Content: View>(title: String? = nil, @ViewBuilder content: () -> Content) -> some View {
        if let title {
            Text(title)
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .foregroundStyle(theme.textMuted)
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: WZ.Space.space4)], spacing: WZ.Space.space4) {
            content()
        }
    }

    /// One tile; `spoken` is what VoiceOver reads instead of the label, `caption` a line under it
    private func tile<Art: View>(label: String, caption: String? = nil, spoken: String? = nil, selected: Bool,
                                 action: @escaping () -> Void, @ViewBuilder art: () -> Art) -> some View {
        Button(action: action) {
            VStack(spacing: WZ.Space.space2) {
                art()
                    .frame(width: 48, height: 48)
                    .background(theme.bgTertiary, in: RoundedRectangle(cornerRadius: WZ.Radius.md, style: .continuous))
                Text(label)
                    .font(.wizard(WZ.FontSize.xs))
                    .foregroundStyle(theme.textSecondary)
                    .lineLimit(1)
                if let caption {
                    Text(caption)
                        .font(.wizard(WZ.FontSize.xs, .semibold))
                        .foregroundStyle(theme.accent)
                        .lineLimit(1)
                }
            }
            .padding(WZ.Space.space3)
            .frame(maxWidth: .infinity)
            .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous)
                    .strokeBorder(selected ? theme.accent : .clear, lineWidth: WZ.BorderWidth.thick)
            }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken ?? (selected ? label : L10n.format("settings.cosmetics.wear", label)))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private func builtins(for kind: CosmeticKind) -> [String] {
        switch kind {
        case .decoration: return CosmeticPacks.decorationIds
        case .effect: return CosmeticPacks.effectIds.filter(BuiltinEffectArt.draws)
        case .nameplate: return CosmeticPacks.nameplateIds
        case .profileFrame: return CosmeticPacks.frameIds
        }
    }

    private func current(_ kind: CosmeticKind) -> CosmeticValue? {
        switch kind {
        case .decoration: return profile.avatarDecoration
        case .effect: return profile.profileEffect
        case .nameplate: return profile.nameplate
        case .profileFrame: return profile.profileFrame
        }
    }

    private func keys(_ kind: CosmeticKind) -> [String] {
        switch kind {
        case .decoration: return ProfileFields.decorationKeys
        case .effect: return ProfileFields.effectKeys
        case .nameplate: return ProfileFields.nameplateKeys
        case .profileFrame: return ProfileFields.frameKeys
        }
    }

    private func parse(_ kind: CosmeticKind, _ value: JSONValue?) -> CosmeticValue? {
        switch kind {
        case .decoration: return CosmeticPacks.parseDecoration(value)
        case .effect: return CosmeticPacks.parseEffect(value)
        case .nameplate: return CosmeticPacks.parseNameplate(value)
        case .profileFrame: return CosmeticPacks.parseFrame(value)
        }
    }

    private func choose(_ kind: CosmeticKind, item: CosmeticPackItem) async {
        await choose(kind, value: CosmeticPacks.profileValue(of: item))
    }

    private func choose(_ kind: CosmeticKind, value: JSONValue?) async {
        guard supported else { return }
        error = nil
        do {
            try await write(kind, value)
        } catch {
            report(error)
        }
    }

    private func write(_ kind: CosmeticKind, _ value: JSONValue?) async throws {
        try await session.writeProfileField(keys(kind), value)
        let parsed = parse(kind, value)
        switch kind {
        case .decoration: profile.avatarDecoration = parsed
        case .effect: profile.profileEffect = parsed
        case .nameplate: profile.nameplate = parsed
        case .profileFrame: profile.profileFrame = parsed
        }
        if let userId = session.userId { CosmeticCache.shared.forget(userId) }
    }

    /// Wears an upload, or takes it off when it is the one worn
    private func wear(_ item: CosmeticPackItem) async {
        if CosmeticUpload.isWearing(current(item.kind), url: item.url) {
            await choose(item.kind, value: nil)
        } else {
            await choose(item.kind, item: item)
        }
    }

    private func report(_ error: Error) {
        if error is AccountDataUnreadable {
            self.error = String(localized: "settings.cosmetics.unreadable")
        } else {
            self.error = L10n.format("common.saveFailed", error.localizedDescription)
        }
    }

    private func uploadTitleKey(_ kind: CosmeticKind) -> String.LocalizationValue {
        switch kind {
        case .decoration: return "profile.decoration.uploadDecoration"
        case .effect: return "profile.effect.uploadEffectOrBorder"
        case .nameplate: return "profile.nameplate.upload"
        case .profileFrame: return "profile.frame.upload"
        }
    }

    private func uploadedKey(_ kind: CosmeticKind) -> String {
        switch kind {
        case .decoration: return "profile.cosmetics.uploadedDecoration"
        case .effect: return "profile.cosmetics.uploadedEffect"
        case .nameplate: return "profile.cosmetics.uploadedNameplate"
        case .profileFrame: return "profile.cosmetics.uploadedFrame"
        }
    }

    private func pick(_ kind: CosmeticKind, photo: Bool) {
        pickKind = kind
        if photo { pickingPhoto = true } else { pickingFile = true }
    }

    private func upload(_ item: PhotosPickerItem, kind: CosmeticKind) async {
        error = nil
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else {
                error = String(localized: "profile.cosmetics.unsupportedFormat")
                return
            }
            await upload(data, fileName: CosmeticUpload.fallbackName(of: kind), kind: kind)
        } catch {
            report(error)
        }
    }

    /// A picture from the Files app: its type and size are checked from the first bytes before it is read whole
    private func upload(fileAt url: URL, kind: CosmeticKind) async {
        error = nil
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        var head = Data()
        if let handle = try? FileHandle(forReadingFrom: url) {
            head = (try? handle.read(upToCount: 12)) ?? Data()
            try? handle.close()
        }
        if let problem = CosmeticUpload.check(mimetype: CosmeticUpload.mimetype(of: head), size: size, kind: kind) {
            show(problem, kind: kind)
            return
        }
        do {
            let data = try Data(contentsOf: url)
            await upload(data, fileName: url.lastPathComponent, kind: kind)
        } catch {
            report(error)
        }
    }

    private func show(_ problem: CosmeticUpload.Problem, kind: CosmeticKind) {
        switch problem {
        case .unsupported: error = String(localized: "profile.cosmetics.unsupportedFormat")
        case .tooLarge: error = L10n.format("profile.cosmetics.sizeLimit", CosmeticUpload.maxMegabytes(of: kind))
        }
    }

    /// Puts a picture, as it is, into your personal pack as a custom cosmetic of this kind
    private func upload(_ data: Data, fileName: String, kind: CosmeticKind) async {
        let mimetype = CosmeticUpload.mimetype(of: data)
        if let problem = CosmeticUpload.check(mimetype: mimetype, size: data.count, kind: kind) {
            show(problem, kind: kind)
            return
        }
        guard let mimetype else { return }
        do {
            let mxc = try await session.uploadMedia(data, mimeType: mimetype)
            var addedName = fileName
            try await session.changePersonalPack { pack in
                let added = try CosmeticUpload.adding(to: pack, kind: kind, fileName: fileName, url: mxc, mimetype: mimetype)
                addedName = added.name
                return added.content
            }
            CosmeticPackLibrary.forgetVisible()
            CopyToast.shared.show(L10n.format(uploadedKey(kind), addedName))
            await loadUploads()
        } catch {
            report(error)
        }
    }

    private func rename(_ item: CosmeticPackItem, to name: String) async {
        error = nil
        do {
            try await session.changePersonalPack { try CosmeticUpload.renaming(shortcode: item.shortcode, to: name, in: $0) }
            CosmeticPackLibrary.forgetVisible()
            await loadUploads()
        } catch {
            report(error)
        }
    }

    /// Removes an upload from the pack; when you wear it, it comes off your profile first
    private func deleteUpload(_ item: CosmeticPackItem) async {
        deleting = nil
        error = nil
        do {
            await loadProfile()
            if CosmeticUpload.isWearing(current(item.kind), url: item.url) { try await write(item.kind, nil) }
            try await session.changePersonalPack { try CosmeticUpload.removing(shortcode: item.shortcode, from: $0) }
            CosmeticPackLibrary.forgetVisible()
            CopyToast.shared.show(String(localized: "profile.cosmetics.deletedCustom"))
            await loadUploads()
        } catch {
            report(error)
        }
    }

    /// Your uploads come from your own pack alone, whether or not the rooms' packs are shown or loaded
    private func loadUploads() async {
        do {
            let content = try await session.readAccountData(CosmeticPacks.userPackType)
            let pack = content.flatMap {
                CosmeticPacks.parsePack(roomId: nil, stateKey: "personal", contents: [JSONValue(any: $0)])
            }
            uploads = pack?.items ?? []
            uploadsUnreadable = false
        } catch {
            uploadsUnreadable = true
        }
    }

    private func loadProfile() async {
        guard let userId = session.userId, let client = session.client else { return }
        supported = ((try? await client.supportsExtendedProfiles()) ?? true)
        if let fields = try? await client.profileFields(userId: userId) {
            profile = ProfileFields.parse(fields)
        }
    }

    private func load() async {
        error = nil
        loading = true
        // Whatever happens below, the page stops saying it is loading
        defer { loading = false }
        await loadUploads()
        if prefs.showCosmeticPacks {
            packs = await CosmeticPackLibrary.subscribedPacks(session: session).filter { $0.roomId != nil }
        } else {
            packs = []
        }
    }
}

/// One tile of a cosmetic kind
private struct CosmeticBuiltinPreview: View {
    let id: String
    let kind: CosmeticKind

    @Environment(\.theme) private var theme

    var body: some View {
        switch kind {
        case .decoration:
            if let image = BuiltinCosmetics.decoration(id) {
                Image(image).resizable().scaledToFit()
            } else {
                fallback
            }
        case .nameplate:
            NameplateStrip(palette: CosmeticPacks.nameplatePalette(.id(id)),
                           image: BuiltinCosmetics.nameplate(id)?.image)
        case .profileFrame:
            if BuiltinCosmetics.frame(id).isEmpty { fallback } else { framePreview }
        case .effect:
            if BuiltinEffectArt.draws(id) { BuiltinEffectPreview(id: id) } else { fallback }
        }
    }

    private var fallback: some View {
        Image("ph-sparkle-regular")
            .font(.system(size: WZ.SizeIcon.lg))
            .foregroundStyle(.secondary)
    }

    private var framePreview: some View {
        ZStack {
            Circle()
                .fill(theme.textMuted.opacity(0.25))
                .frame(width: 22, height: 22)
            ForEach(["back", "front"], id: \.self) { layer in
                BuiltinFrameArtLayer(pieces: BuiltinCosmetics.frame(id).filter { $0.layer == layer }, size: 40)
            }
        }
    }
}

/// The preview of one pack item, by its kind
private struct CosmeticItemPreview: View {
    let item: CosmeticPackItem

    var body: some View {
        switch item.kind {
        case .nameplate:
            NameplateStrip(palette: item.palette, url: item.url)
        case .profileFrame:
            if let centre = item.pieces.first(where: { $0.pos == "center" }) ?? item.pieces.first {
                CosmeticImage(url: centre.url)
            } else {
                CosmeticImage(url: item.url)
            }
        default:
            CosmeticImage(url: item.url)
        }
    }
}

/// The preview of one of your uploads, animated when the picture is
private struct CosmeticUploadPreview: View {
    let item: CosmeticPackItem

    var body: some View {
        if item.kind == .nameplate {
            NameplateStrip(palette: item.palette, url: item.url, animated: true)
        } else {
            CosmeticAnimatedImage(url: item.url)
        }
    }
}

/// A small nameplate: its art under its palette tint
private struct NameplateStrip: View {
    let palette: String?
    var url: String? = nil
    var image: String? = nil
    var animated = false

    var body: some View {
        let color = CosmeticPacks.paletteColor(palette)
        RoundedRectangle(cornerRadius: WZ.Radius.sm, style: .continuous)
            .fill(LinearGradient(colors: [color.opacity(0.25), color.opacity(0.75)], startPoint: .leading,
                                 endPoint: .trailing))
            .overlay {
                if let image {
                    Image(image).resizable().scaledToFill().clipped()
                } else if let url {
                    if animated {
                        CosmeticAnimatedImage(url: url)
                    } else {
                        CosmeticImage(url: url, contentMode: .fill).clipped()
                    }
                }
            }
    }
}

/// Picks which cosmetic packs of the joined rooms the account is subscribed to
private struct CosmeticPacksSheet: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.theme) private var theme

    @State private var packs: [CosmeticPack] = []
    @State private var subscribed: Set<CosmeticPackRef> = []
    @State private var loading = true
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if loading {
                    Text(String(localized: "common.loading"))
                        .font(.wizard(WZ.FontSize.md))
                        .foregroundStyle(theme.textMuted)
                        .frame(maxWidth: .infinity)
                        .listRowBackground(theme.groupedRow)
                } else if packs.isEmpty {
                    Text(String(localized: "settings.cosmetics.empty")).foregroundStyle(theme.textMuted)
                        .listRowBackground(theme.groupedRow)
                    Button(String(localized: "common.retry")) { Task { await load() } }
                        .foregroundStyle(theme.control)
                        .listRowBackground(theme.groupedRow)
                }
                ForEach(Array(packs.enumerated()), id: \.offset) { _, pack in
                    if let roomId = pack.roomId {
                        let ref = CosmeticPackRef(roomId: roomId, stateKey: pack.stateKey)
                        Button { Task { await toggle(ref) } } label: {
                            HStack(spacing: WZ.Space.space4) {
                                VStack(alignment: .leading, spacing: WZ.Space.space1) {
                                    Text(pack.displayName).font(.wizard(WZ.FontSize.md, .medium))
                                        .foregroundStyle(theme.textPrimary)
                                    Text(L10n.format("room.settings.cosmetics.items", pack.items.count))
                                        .font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.textMuted)
                                }
                                Spacer()
                                Image(subscribed.contains(ref) ? "ph-check-circle-fill" : "ph-circle-regular")
                                    .foregroundStyle(subscribed.contains(ref) ? theme.accent : theme.textMuted)
                            }
                        }
                        .listRowBackground(theme.groupedRow)
                    }
                }
                if let error {
                    Text(error).font(.wizard(WZ.FontSize.sm)).foregroundStyle(theme.error)
                        .listRowBackground(theme.groupedRow)
                }
            }
            .scrollContentBackground(.hidden)
            .background(theme.groupedBackground.ignoresSafeArea())
            .navigationTitle(String(localized: "settings.emojisStickers.selectPacks"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "common.done")) { dismiss() }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        loading = true
        packs = await CosmeticPackLibrary.availablePacks(session: session)
        subscribed = Set(CosmeticPacks.subscribedRefs(await CosmeticPackLibrary.subscriptions(session: session)))
        loading = false
    }

    private func toggle(_ ref: CosmeticPackRef) async {
        let on = !subscribed.contains(ref)
        do {
            try await CosmeticPackLibrary.setSubscribed(on, ref: ref, session: session)
            if on { subscribed.insert(ref) } else { subscribed.remove(ref) }
            error = nil
        } catch {
            self.error = L10n.format("common.saveFailed", error.localizedDescription)
        }
    }
}
