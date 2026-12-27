import SwiftUI
import UniformTypeIdentifiers
import MudrixCore

/// Export and import of the room keys as a passphrase-protected file (the format Element uses too).
/// The buttons live in the settings list, but the file importer, alerts and share sheet are
/// presented by `RoomKeysPrompts` on the settings page: presenters on a view inside the list
/// (previously an `EmptyView`) never appear.
@MainActor
final class RoomKeysModel: ObservableObject {
    @Published var exporting = false
    @Published var importing = false
    @Published var pickingFile = false
    @Published var importFile: URL?
    @Published var passphrase = ""
    @Published var confirm = ""
    @Published var busy = false
    @Published var status: (text: String, isError: Bool)?
    @Published var exported: URL?

    func beginExport() {
        passphrase = ""
        confirm = ""
        status = nil
        exporting = true
    }

    func beginImport() {
        status = nil
        pickingFile = true
    }

    func handlePicked(_ result: Result<URL, Error>) {
        guard case .success(let url) = result else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent("room-keys-import.txt")
        try? FileManager.default.removeItem(at: copy)
        do {
            try FileManager.default.copyItem(at: url, to: copy)
            importFile = copy
            passphrase = ""
            importing = true
        } catch {
            status = (L10n.format("settings.roomKeys.importFailed", error.localizedDescription), true)
        }
    }

    func cancelImport() {
        if let importFile { try? FileManager.default.removeItem(at: importFile) }
    }

    func export(_ session: MatrixSession) async {
        if let problem = RoomKeyFiles.exportProblem(passphrase: passphrase, confirm: confirm) {
            status = (L10n.format(problem), true)
            return
        }
        guard let client = session.client else { return }
        busy = true
        defer { busy = false }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("mudrix-room-keys.txt")
        try? FileManager.default.removeItem(at: file)
        do {
            try await client.exportRoomKeys(path: file.path, passphrase: passphrase)
            status = (L10n.format("settings.roomKeys.exportSuccess"), false)
            exported = file
        } catch {
            status = (L10n.format("settings.roomKeys.exportFailed", error.localizedDescription), true)
        }
        passphrase = ""
        confirm = ""
    }

    func cleanExport() {
        if let exported { try? FileManager.default.removeItem(at: exported) }
        exported = nil
    }

    func runImport(_ session: MatrixSession) async {
        guard let client = session.client, let file = importFile else { return }
        busy = true
        defer {
            busy = false
            try? FileManager.default.removeItem(at: file)
            importFile = nil
            passphrase = ""
        }
        do {
            let result = try await client.importRoomKeys(path: file.path, passphrase: passphrase)
            status = (L10n.format("settings.roomKeys.importSuccess", result.imported), false)
        } catch {
            let known = RoomKeyFiles.importErrorKey(error.localizedDescription).map { L10n.format($0) }
            status = (L10n.format("settings.roomKeys.importFailed", known ?? error.localizedDescription), true)
        }
    }
}

struct RoomKeysSection: View {
    @ObservedObject var model: RoomKeysModel

    var body: some View {
        SettingsSection(title: "settings.roomKeys.title", note: "settings.roomKeys.description") {
            Button(String(localized: "settings.roomKeys.exportBtn")) { model.beginExport() }
                .disabled(model.busy)
            Button(String(localized: "settings.roomKeys.importBtn")) { model.beginImport() }
                .disabled(model.busy)
        }
        if let status = model.status { StatusText(text: status.text) }
    }
}

struct RoomKeysPrompts: ViewModifier {
    @ObservedObject var model: RoomKeysModel
    @EnvironmentObject private var session: MatrixSession

    func body(content: Content) -> some View {
        content
            .fileImporter(isPresented: $model.pickingFile, allowedContentTypes: [.data, .plainText]) { result in
                Task { @MainActor in model.handlePicked(result) }
            }
            .alert(String(localized: "settings.roomKeys.exportTitle"), isPresented: $model.exporting) {
                SecureField(String(localized: "settings.roomKeys.passphrase"), text: $model.passphrase)
                SecureField(String(localized: "settings.roomKeys.confirmPassphrase"), text: $model.confirm)
                Button(String(localized: "settings.roomKeys.exportBtn")) { Task { await model.export(session) } }
                Button(String(localized: "common.cancel"), role: .cancel) {}
            } message: {
                if let problem = RoomKeyFiles.exportProblem(passphrase: model.passphrase, confirm: model.confirm), !model.confirm.isEmpty {
                    Text(L10n.format(problem))
                }
            }
            .alert(String(localized: "settings.roomKeys.importTitle"), isPresented: $model.importing) {
                SecureField(String(localized: "settings.roomKeys.passphrase"), text: $model.passphrase)
                Button(String(localized: "settings.roomKeys.importBtn")) { Task { await model.runImport(session) } }
                Button(String(localized: "common.cancel"), role: .cancel) { model.cancelImport() }
            }
            .sheet(item: Binding(get: { model.exported.map { IdentifiedString(id: $0.path) } }, set: { if $0 == nil { model.cleanExport() } })) { item in
                ShareLink(item: URL(fileURLWithPath: item.id)) {
                    Label(String(localized: "settings.roomKeys.exportBtn"), image: "ph-export-regular")
                }
                .padding(WZ.Space.space7)
                .presentationDetents([.height(160)])
            }
    }
}
