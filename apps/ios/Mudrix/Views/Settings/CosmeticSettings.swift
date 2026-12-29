import PhotosUI
import SwiftUI
import MudrixCore

/// Settings > Cosmetics: your profile card, what you wear, and one tab per kind to wear, upload and add from. A tap
/// wears a tile at once (the worn one comes off) and is saved behind it.
struct CosmeticSettings: View {
    @EnvironmentObject private var session: MatrixSession
    @EnvironmentObject private var prefs: AppPreferences
    @Environment(\.theme) private var theme

    @StateObject private var store = CosmeticStore()
    @State private var kind = CosmeticKind.decoration
    @State private var query = ""
    @State private var pickingPhoto = false
    @State private var pickingFile = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var deleting: CosmeticPackItem?
    @State private var renameItem: CosmeticPackItem?
    @State private var renaming = false
    @State private var renameText = ""

    private var me: CosmeticMe {
        CosmeticMe(name: session.displayName ?? session.userId ?? "", url: session.avatarUrl, id: session.userId)
    }

    private var builtin: [CosmeticPackItem] { CosmeticCatalog.builtinItems(kind) }

    private var showsSearch: Bool {
        let total = CosmeticCatalog.total(kind: kind, uploads: store.uploadsPack, packs: store.packs, builtin: builtin)
        return CosmeticCatalog.showsSearch(total: total)
    }

    private var layout: CosmeticLayout {
        let split = CosmeticCatalog.split(store.packs, subscribed: store.subscribed)
        return CosmeticCatalog.layout(kind: kind, query: showsSearch ? query : "", uploads: store.uploadsPack,
                                      added: split.added, more: split.more, builtin: builtin)
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: WZ.Space.space6) {
                intro
                CosmeticPreviewCard(profile: store.worn)
                chips
                tabs
                if showsSearch { searchField }
                groups
                status
                showPacksCard
            }
            .padding(.horizontal, WZ.Space.space5)
            .padding(.vertical, WZ.Space.space4)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(theme.groupedBackground.ignoresSafeArea())
        .navigationTitle(String(localized: "settings.cosmetics.title"))
        .navigationBarTitleDisplayMode(.inline)
        .font(.wizard(WZ.FontSize.lg))
        .foregroundStyle(theme.textPrimary)
        .task { await store.start(session) }
        .photosPicker(isPresented: $pickingPhoto, selection: $photos, maxSelectionCount: 20, matching: .images,
                      preferredItemEncoding: .current)
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            upload(items.map { CosmeticSource.photo($0) })
        }
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.image], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            upload(urls.map { CosmeticSource.file($0) })
        }
        .textEntryAlert("settings.cosmetics.renameTitle", isPresented: $renaming, text: $renameText, placeholder: "",
                        confirm: "common.save", capitalization: .sentences) { name in
            guard let item = renameItem else { return }
            Task { await store.rename(item, to: name) }
        }
        .confirmationDialog(deleting.map { L10n.format("settings.cosmetics.deleteTitle", $0.name) } ?? "",
                            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { item in
            Button(String(localized: "common.delete"), role: .destructive) { Task { await store.delete(item) } }
        } message: { _ in
            Text(String(localized: "settings.cosmetics.deleteBody"))
        }
    }

    private func upload(_ sources: [CosmeticSource]) {
        let target = kind
        Task { await store.upload(sources, kind: target) }
    }

    // MARK: Top of the page

    private var intro: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space3) {
            Text(String(localized: "settings.cosmetics.note"))
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textMuted)
            if !store.supported {
                Text(String(localized: "settings.account.extendedProfileUnsupported"))
                    .font(.wizard(WZ.FontSize.md))
                    .foregroundStyle(theme.textMuted)
            }
            if !prefs.showCosmeticPacks { packsOffNotice }
        }
    }

    private var packsOffNotice: some View {
        HStack(spacing: WZ.Space.space4) {
            Text(String(localized: "settings.cosmetics.packsOff"))
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
            Spacer(minLength: 0)
            Button { prefs.showCosmeticPacks = true } label: {
                Text(String(localized: "common.show"))
                    .font(.wizard(WZ.FontSize.md, .semibold))
                    .foregroundStyle(theme.control)
                    .padding(.horizontal, WZ.Space.space4)
                    .minTouchTarget()
            }
            .buttonStyle(.plain)
        }
        .padding(WZ.Space.space4)
        .background(theme.fill, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
    }

    @ViewBuilder
    private var chips: some View {
        let list = CosmeticCatalog.chips(of: store.worn)
        if !list.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: WZ.Space.space3) {
                    ForEach(list, id: \.kind) { chip in chipButton(chip) }
                }
            }
        }
    }

    private func chipName(_ chip: CosmeticChip) -> String {
        let packs = [store.uploadsPack].compactMap { $0 } + store.packs
        return CosmeticCatalog.name(of: chip.url, kind: chip.kind, builtin: CosmeticCatalog.builtinItems(chip.kind), packs: packs)
            ?? NSLocalizedString(chip.kind.titleKey, comment: "")
    }

    private func chipButton(_ chip: CosmeticChip) -> some View {
        let name = chipName(chip)
        return Button { Task { await store.wear(chip.kind, nil) } } label: {
            HStack(spacing: WZ.Space.space3) {
                Text(verbatim: name)
                    .font(.wizard(WZ.FontSize.sm, .medium))
                    .lineLimit(1)
                Image("ph-x-regular").font(.system(size: WZ.SizeIcon.xs))
            }
            .foregroundStyle(theme.textPrimary)
            .padding(.horizontal, WZ.Space.space4)
            .minTouchTarget()
            .background(theme.fill, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!store.supported)
        .accessibilityLabel(L10n.format("settings.cosmetics.takeOff", name))
    }

    // MARK: Tabs and search

    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(CosmeticKind.allCases) { tab in tabButton(tab) }
        }
        .overlay(alignment: .bottom) { Divider() }
    }

    private func tabButton(_ tab: CosmeticKind) -> some View {
        let selected = tab == kind
        return Button { kind = tab } label: {
            Text(NSLocalizedString("settings.cosmetics.tab.\(tab.rawValue)", comment: ""))
                .font(.wizard(WZ.FontSize.sm, .semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .foregroundStyle(selected ? theme.textPrimary : theme.textMuted)
                .frame(maxWidth: .infinity, minHeight: WZ.Size.touchTarget)
                .overlay(alignment: .bottom) {
                    if selected { Rectangle().fill(theme.accent).frame(height: 2) }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private var searchField: some View {
        TextField("", text: $query,
                  prompt: Text(String(localized: "settings.cosmetics.search")).foregroundColor(theme.textMuted))
            .wizardField()
            .submitLabel(.search)
            .autocorrectionDisabled()
            .accessibilityLabel(String(localized: "settings.cosmetics.search"))
    }

    // MARK: Groups

    private var groups: some View {
        let layout = self.layout
        return VStack(alignment: .leading, spacing: WZ.Space.space6) {
            uploadsGroup(layout)
            ForEach(layout.added) { entry in packGroup(entry, added: true) }
            builtinGroup(layout)
            moreGroups(layout)
            if store.loadingPacks {
                Text(String(localized: "common.loading"))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            } else if layout.isEmpty, !CosmeticCatalog.needle(showsSearch ? query : "").isEmpty {
                Text(String(localized: "common.noResults"))
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
            }
        }
        .id(kind)
    }

    private func isWorn(_ item: CosmeticPackItem) -> Bool {
        CosmeticUpload.isWearing(store.worn.worn(item.kind), url: item.url)
    }

    private func press(_ item: CosmeticPackItem) {
        let value: JSONValue? = isWorn(item) ? nil : CosmeticPacks.profileValue(of: item)
        Task { await store.wear(item.kind, value) }
    }

    @ViewBuilder
    private func uploadsGroup(_ layout: CosmeticLayout) -> some View {
        if layout.showsUploads {
            CosmeticSection(title: String(localized: "profile.cosmetics.myUploads")) {
                if store.uploadsUnreadable {
                    Text(String(localized: "settings.cosmetics.unreadable"))
                        .font(.wizard(WZ.FontSize.sm))
                        .foregroundStyle(theme.error)
                }
                CosmeticItemGrid(items: layout.uploads, kind: kind, first: { uploadTile(layout) }, tile: { uploadItem($0) })
            }
        }
    }

    @ViewBuilder
    private func uploadTile(_ layout: CosmeticLayout) -> some View {
        if layout.showsUploadTile {
            CosmeticUploadTile(kind: kind, uploading: store.uploading,
                               onPhoto: { pickingPhoto = true }, onFile: { pickingFile = true })
        }
    }

    private func uploadItem(_ item: CosmeticPackItem) -> some View {
        CosmeticTile(item: item, me: me, worn: isWorn(item), live: true, enabled: store.supported,
                     onPress: { press(item) },
                     onRename: {
                         renameItem = item
                         renameText = item.name
                         renaming = true
                     },
                     onDelete: { deleting = item })
    }

    private func packItem(_ item: CosmeticPackItem) -> some View {
        let worn = isWorn(item)
        return CosmeticTile(item: item, me: me, worn: worn, live: worn, enabled: store.supported, onPress: { press(item) })
    }

    private func packGroup(_ entry: CosmeticPackEntry, added: Bool) -> some View {
        CosmeticSection(title: entry.pack.displayName, subtitle: store.roomName(entry.pack.roomId),
                        trailing: { packButton(entry.pack, added: added) }) {
            CosmeticItemGrid(items: entry.items, kind: kind, first: { EmptyView() }, tile: { packItem($0) })
        }
    }

    @ViewBuilder
    private func packButton(_ pack: CosmeticPack, added: Bool) -> some View {
        if added {
            Button { Task { await store.setAdded(pack, false) } } label: {
                Image("ph-x-regular")
                    .font(.system(size: WZ.SizeIcon.sm))
                    .foregroundStyle(theme.textSecondary)
                    .frame(width: WZ.Size.touchTarget, height: WZ.Size.touchTarget)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.format("settings.cosmetics.removePack", pack.displayName))
        } else {
            Button { Task { await store.setAdded(pack, true) } } label: {
                HStack(spacing: WZ.Space.space2) {
                    Image("ph-plus-bold").font(.system(size: WZ.SizeIcon.xs))
                    Text(String(localized: "common.add")).font(.wizard(WZ.FontSize.md, .semibold))
                }
                .foregroundStyle(theme.control)
                .padding(.horizontal, WZ.Space.space4)
                .minTouchTarget()
                .background(theme.fill, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.format("settings.cosmetics.addPack", pack.displayName))
        }
    }

    @ViewBuilder
    private func builtinGroup(_ layout: CosmeticLayout) -> some View {
        if !layout.builtin.isEmpty {
            CosmeticSection(title: String(localized: "profile.cosmetics.builtin")) {
                CosmeticItemGrid(items: layout.builtin, kind: kind, first: { EmptyView() }, tile: { packItem($0) })
            }
        }
    }

    @ViewBuilder
    private func moreGroups(_ layout: CosmeticLayout) -> some View {
        if !layout.more.isEmpty {
            Divider()
            Text(String(localized: "settings.cosmetics.more"))
                .font(.wizard(WZ.FontSize.xl, .semibold))
            ForEach(layout.more) { entry in packGroup(entry, added: false) }
        }
    }

    // MARK: Bottom of the page

    @ViewBuilder
    private var status: some View {
        if let message = store.message {
            Text(message)
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.error)
        }
    }

    private var showPacksCard: some View {
        ToggleRow(label: "settings.cosmetics.showPacks", note: "settings.cosmetics.showPacksDescription",
                  isOn: $prefs.showCosmeticPacks)
            .padding(WZ.Space.space4)
            .background(theme.groupedRow, in: RoundedRectangle(cornerRadius: WZ.Radius.lg, style: .continuous))
    }
}

/// A titled group of tiles, with a button at the end of its title
private struct CosmeticSection<Trailing: View, Content: View>: View {
    let title: String
    var subtitle: String? = nil
    @ViewBuilder let trailing: () -> Trailing
    @ViewBuilder let content: () -> Content

    @Environment(\.theme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            HStack(spacing: WZ.Space.space3) {
                heading
                Spacer(minLength: WZ.Space.space3)
                trailing()
            }
            content()
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space1) {
            Text(verbatim: title)
                .font(.wizard(WZ.FontSize.lg, .semibold))
                .lineLimit(2)
            if let subtitle {
                Text(verbatim: subtitle)
                    .font(.wizard(WZ.FontSize.sm))
                    .foregroundStyle(theme.textMuted)
                    .lineLimit(1)
            }
        }
    }
}

extension CosmeticSection where Trailing == EmptyView {
    init(title: String, subtitle: String? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.init(title: title, subtitle: subtitle, trailing: { EmptyView() }, content: content)
    }
}

/// A compact profile card of your own, with what you wear on it as it changes
private struct CosmeticPreviewCard: View {
    let profile: ExtendedProfile

    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme

    var body: some View {
        let name = session.displayName ?? session.userId ?? ""
        VStack(spacing: 0) {
            ProfileBannerHeader(userId: session.userId ?? "", name: name, avatarUrl: session.avatarUrl,
                                accent: profile.accent, decoration: profile.avatarDecoration,
                                profileFrame: profile.profileFrame, effect: profile.profileEffect) { EmptyView() }
            CosmeticNameplate(value: profile.nameplate) { identity(name) }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(WZ.Space.space4)
        }
        .background(theme.bgSecondary, in: RoundedRectangle(cornerRadius: WZ.Radius.xl, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func identity(_ name: String) -> some View {
        VStack(alignment: .leading, spacing: WZ.Space.space1) {
            Text(verbatim: name)
                .font(.wizard(WZ.FontSize.xl, .semibold))
                .foregroundStyle(theme.textPrimary)
                .lineLimit(1)
            Text(verbatim: session.userId ?? "")
                .font(.wizard(WZ.FontSize.sm))
                .foregroundStyle(theme.textMuted)
                .lineLimit(1)
                .sensitive()
        }
    }
}
