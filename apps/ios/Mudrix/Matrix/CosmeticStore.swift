import Foundation
import MudrixCore
import PhotosUI
import SwiftUI

/// A picture picked to become a cosmetic
enum CosmeticSource {
    case file(URL)
    case photo(PhotosPickerItem)
}

/// Everything the Cosmetics page works on: what you wear, your uploads and the packs, and the changes to them.
/// A change shows at once and is saved behind it; the saves of the profile run one after another.
@MainActor
final class CosmeticStore: ObservableObject {
    @Published private(set) var saved = ExtendedProfile()
    @Published private(set) var drafts: [CosmeticKind: CosmeticDraft] = [:]
    @Published private(set) var supported = true
    @Published private(set) var uploadsPack: CosmeticPack?
    @Published private(set) var uploadsUnreadable = false
    /// Every cosmetic pack of your rooms and spaces, and the ones you added
    @Published private(set) var packs: [CosmeticPack] = []
    @Published private(set) var subscribed: Set<CosmeticPackRef> = []
    @Published private(set) var loadingPacks = false
    @Published private(set) var uploading = false
    @Published var message: String?

    private weak var session: MatrixSession?
    private var turns = CosmeticWearTurns()
    private var saving: Task<Void, Never>?

    /// What you wear, with the picks that are still being saved
    var worn: ExtendedProfile { saved.applying(drafts) }

    var uploadItems: [CosmeticPackItem] { uploadsPack?.items ?? [] }

    func start(_ session: MatrixSession) async {
        self.session = session
        await loadProfile()
        await loadUploads()
        await loadPacks()
    }

    func roomName(_ roomId: String?) -> String? {
        guard let roomId, let list = session?.roomList else { return nil }
        return list.room(id: roomId)?.displayName ?? list.spaces.first { $0.id == roomId }?.name
    }

    // MARK: Reading

    func loadProfile() async {
        guard let userId = session?.userId, let client = session?.client else { return }
        supported = ((try? await client.supportsExtendedProfiles()) ?? true)
        if let fields = try? await client.profileFields(userId: userId) {
            saved = ProfileFields.parse(fields)
        }
    }

    /// Your uploads come from your own pack alone, so they show without the packs of your rooms
    func loadUploads() async {
        guard let session else { return }
        do {
            applyUploads(try await session.readAccountData(CosmeticPacks.userPackType))
            uploadsUnreadable = false
        } catch {
            uploadsUnreadable = true
        }
    }

    private func applyUploads(_ content: [String: Any]?) {
        uploadsPack = content.flatMap {
            CosmeticPacks.parsePack(roomId: nil, stateKey: "personal", contents: [JSONValue(any: $0)])
        }
    }

    /// The packs you added come first, then the rest of your rooms and spaces
    func loadPacks() async {
        guard let session else { return }
        loadingPacks = true
        defer { loadingPacks = false }
        let refs = CosmeticPacks.subscribedRefs(await CosmeticPackLibrary.subscriptions(session: session))
        subscribed = Set(refs)
        var added: [CosmeticPack] = []
        for ref in refs {
            let found = await CosmeticPackLibrary.packs(in: ref.roomId, session: session)
            added.append(contentsOf: found.filter { $0.stateKey == ref.stateKey })
        }
        packs = CosmeticCatalog.merged([added])
        let all = await CosmeticPackLibrary.availablePacks(session: session)
        packs = CosmeticCatalog.merged([added, all])
    }

    // MARK: Wearing

    /// Wears `value` of one kind, or takes it off with nil. Resolves to whether it was saved.
    @discardableResult
    func wear(_ kind: CosmeticKind, _ value: JSONValue?) async -> Bool {
        guard supported else { return false }
        let turn = turns.next(kind)
        drafts[kind] = CosmeticDraft(value: CosmeticPacks.parse(kind, value))
        let previous = saving
        let task = Task { () -> Bool in
            await previous?.value
            return await self.save(kind, value, turn: turn)
        }
        saving = Task { _ = await task.value }
        return await task.value
    }

    private func save(_ kind: CosmeticKind, _ value: JSONValue?, turn: Int) async -> Bool {
        guard turns.isLast(kind, turn) else { return true }
        var done = true
        do {
            try await session?.writeProfileField(ProfileFields.keys(for: kind), value)
            saved = saved.wearing(CosmeticPacks.parse(kind, value), as: kind)
            if let userId = session?.userId { CosmeticCache.shared.forget(userId) }
        } catch {
            done = false
            message = L10n.format("common.saveFailed", error.localizedDescription)
        }
        if turns.isLast(kind, turn) { drafts[kind] = nil }
        return done
    }

    // MARK: Packs

    /// Adds a pack of a room to your packs or takes it out; the page shows it before the server has it
    func setAdded(_ pack: CosmeticPack, _ added: Bool) async {
        guard let session, let roomId = pack.roomId else { return }
        let ref = CosmeticPackRef(roomId: roomId, stateKey: pack.stateKey)
        message = nil
        if added { subscribed.insert(ref) } else { subscribed.remove(ref) }
        do {
            try await CosmeticPackLibrary.setSubscribed(added, ref: ref, session: session)
        } catch {
            report(error)
            subscribed = Set(CosmeticPacks.subscribedRefs(await CosmeticPackLibrary.subscriptions(session: session)))
        }
    }

    // MARK: Uploads

    private struct Prepared {
        let mxc: String
        let fileName: String
        /// The picture came without a name, so it is called after its kind and gets a number
        let numbered: Bool
        let mimetype: String
    }

    /// Uploads the pictures into your pack. One picture is worn after it; several are only added.
    func upload(_ sources: [CosmeticSource], kind: CosmeticKind) async {
        guard let session, !sources.isEmpty else { return }
        message = nil
        uploading = true
        defer { uploading = false }
        var prepared: [Prepared] = []
        for source in sources {
            do {
                if let one = try await prepare(source, kind: kind, session: session) { prepared.append(one) }
            } catch {
                report(error)
            }
        }
        guard !prepared.isEmpty else { return }
        do {
            var added: [CosmeticPackItem] = []
            let written = try await session.changePersonalPack { pack in
                var content = pack
                added = []
                for file in prepared {
                    let result = try CosmeticUpload.adding(to: content, kind: kind, fileName: file.fileName,
                                                           numbered: file.numbered, url: file.mxc,
                                                           mimetype: file.mimetype)
                    content = result.content
                    added.append(CosmeticPackItem(shortcode: result.shortcode, name: result.name, url: file.mxc, kind: kind,
                                                  palette: nil, pieces: []))
                }
                return content
            }
            applyUploads(written)
            CosmeticPackLibrary.forgetVisible()
            toastUploaded(added, kind: kind)
            if sources.count == 1, added.count == 1, let item = added.first {
                await wear(kind, CosmeticPacks.profileValue(of: item))
            }
        } catch {
            report(error)
        }
    }

    private func toastUploaded(_ added: [CosmeticPackItem], kind: CosmeticKind) {
        if added.count == 1, let item = added.first {
            CopyToast.shared.show(L10n.format(Self.uploadedKey(kind), item.name))
        } else {
            CopyToast.shared.show(String(localized: "settings.cosmetics.uploadsDone"))
        }
    }

    private static func uploadedKey(_ kind: CosmeticKind) -> String {
        switch kind {
        case .decoration: return "profile.cosmetics.uploadedDecoration"
        case .effect: return "profile.cosmetics.uploadedEffect"
        case .nameplate: return "profile.cosmetics.uploadedNameplate"
        case .profileFrame: return "profile.cosmetics.uploadedFrame"
        }
    }

    /// Reads one picture, checks its type and size from its bytes, and uploads it; nil (with a message) when it is refused
    private func prepare(_ source: CosmeticSource, kind: CosmeticKind, session: MatrixSession) async throws -> Prepared? {
        switch source {
        case .photo(let item):
            guard let data = try await item.loadTransferable(type: Data.self) else {
                show(.unsupported, kind: kind)
                return nil
            }
            // Photos doesn't give the name of the file
            let name = NSLocalizedString("settings.cosmetics.kind.\(kind.rawValue)", comment: "")
            return try await send(data, fileName: name, numbered: true, kind: kind, session: session)
        case .file(let url):
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            let head = Self.firstBytes(of: url)
            if let problem = CosmeticUpload.check(mimetype: CosmeticUpload.mimetype(of: head), size: size, kind: kind) {
                show(problem, kind: kind)
                return nil
            }
            let data = try await Task.detached { try Data(contentsOf: url) }.value
            return try await send(data, fileName: url.lastPathComponent, kind: kind, session: session)
        }
    }

    private static func firstBytes(of url: URL) -> Data {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return Data() }
        defer { try? handle.close() }
        return (try? handle.read(upToCount: 12)) ?? Data()
    }

    private func send(_ data: Data, fileName: String, numbered: Bool = false, kind: CosmeticKind, session: MatrixSession) async throws -> Prepared? {
        let mimetype = CosmeticUpload.mimetype(of: data)
        if let problem = CosmeticUpload.check(mimetype: mimetype, size: data.count, kind: kind) {
            show(problem, kind: kind)
            return nil
        }
        guard let mimetype else { return nil }
        let mxc = try await session.uploadMedia(data, mimeType: mimetype)
        return Prepared(mxc: mxc, fileName: fileName, numbered: numbered, mimetype: mimetype)
    }

    private func show(_ problem: CosmeticUpload.Problem, kind: CosmeticKind) {
        switch problem {
        case .unsupported: message = String(localized: "profile.cosmetics.unsupportedFormat")
        case .tooLarge: message = L10n.format("profile.cosmetics.sizeLimit", "\(CosmeticUpload.maxMegabytes(of: kind))")
        }
    }

    func rename(_ item: CosmeticPackItem, to name: String) async {
        guard let session else { return }
        message = nil
        do {
            let written = try await session.changePersonalPack {
                try CosmeticUpload.renaming(shortcode: item.shortcode, to: name, in: $0)
            }
            if written != nil { applyUploads(written) }
            CosmeticPackLibrary.forgetVisible()
        } catch {
            report(error)
        }
    }

    /// Removes an upload from your pack; when you wear it, it comes off your profile first, and if that fails nothing is deleted
    func delete(_ item: CosmeticPackItem) async {
        guard let session else { return }
        message = nil
        await loadProfile()
        if CosmeticUpload.isWearing(worn.worn(item.kind), url: item.url) {
            guard await wear(item.kind, nil) else { return }
        }
        do {
            let written = try await session.changePersonalPack { try CosmeticUpload.removing(shortcode: item.shortcode, from: $0) }
            if written != nil { applyUploads(written) } else { await loadUploads() }
            CosmeticPackLibrary.forgetVisible()
            CopyToast.shared.show(String(localized: "profile.cosmetics.deletedCustom"))
        } catch {
            report(error)
        }
    }

    private func report(_ error: Error) {
        if error is AccountDataUnreadable {
            message = String(localized: "settings.cosmetics.unreadable")
        } else {
            message = L10n.format("common.saveFailed", error.localizedDescription)
        }
    }
}
