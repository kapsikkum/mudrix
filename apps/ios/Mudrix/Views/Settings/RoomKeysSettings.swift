import SwiftUI
import UniformTypeIdentifiers
import MudrixCore

/// Export and import of the room keys as a passphrase-protected file (the format Element uses too)
struct RoomKeysSection: View {
    @EnvironmentObject private var session: MatrixSession
    @Environment(\.theme) private var theme
    @State private var exporting = false
    @State private var importing = false
    @State private var pickingFile = false
    @State private var importFile: URL?
    @State private var passphrase = ""
    @State private var confirm = ""
    @State private var busy = false
    @State private var status: (text: String, isError: Bool)?
    @State private var exported: URL?

    var body: some View {
        // The presenters hang off this section itself: on an `EmptyView` inside the settings list
        // they never presented, so Export and Import appeared to do nothing
        Group {
            SettingsSection(title: "settings.roomKeys.title", note: "settings.roomKeys.description") {
                Button {
                    passphrase = ""
                    confirm = ""
                    status = nil
                    exporting = true
                } label: {
                    Text(String(localized: "settings.roomKeys.exportBtn"))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .disabled(busy)
                Button {
                    status = nil
                    pickingFile = true
                } label: {
                    Text(String(localized: "settings.roomKeys.importBtn"))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .disabled(busy)
            }
            if let status { StatusText(text: status.text) }
        }
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.data, .plainText]) { result in
            switch result {
            case .success(let url):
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
            case .failure(let error) where !RoomKeyFiles.isCancellation(error):
                status = (L10n.format("settings.roomKeys.importFailed", error.localizedDescription), true)
            case .failure:
                break
            }
        }
        .alert(String(localized: "settings.roomKeys.exportTitle"), isPresented: $exporting) {
            SecureField(String(localized: "settings.roomKeys.passphrase"), text: $passphrase)
            SecureField(String(localized: "settings.roomKeys.confirmPassphrase"), text: $confirm)
            Button(String(localized: "settings.roomKeys.exportBtn")) { Task { await export() } }
                .disabled(RoomKeyFiles.exportProblem(passphrase: passphrase, confirm: confirm) != nil)
            Button(String(localized: "common.cancel"), role: .cancel) {
                passphrase = ""
                confirm = ""
            }
        } message: {
            if let problem = RoomKeyFiles.exportProblem(passphrase: passphrase, confirm: confirm), !confirm.isEmpty {
                Text(L10n.format(problem))
            }
        }
        .alert(String(localized: "settings.roomKeys.importTitle"), isPresented: $importing) {
            SecureField(String(localized: "settings.roomKeys.passphrase"), text: $passphrase)
            Button(String(localized: "settings.roomKeys.importBtn")) { Task { await runImport() } }
            Button(String(localized: "common.cancel"), role: .cancel) { cancelImport() }
        }
        .sheet(item: Binding(get: { exported.map { IdentifiedString(id: $0.path) } }, set: { if $0 == nil { cleanExport() } })) { item in
            ShareLink(item: URL(fileURLWithPath: item.id)) {
                Label(String(localized: "settings.roomKeys.exportBtn"), image: "ph-export-regular")
            }
            .padding(WZ.Space.space7)
            .presentationDetents([.height(160)])
        }
    }

    private func cancelImport() {
        if let importFile { try? FileManager.default.removeItem(at: importFile) }
        importFile = nil
        passphrase = ""
    }

    private func export() async {
        if let problem = RoomKeyFiles.exportProblem(passphrase: passphrase, confirm: confirm) {
            status = (L10n.format(problem), true)
            return
        }
        guard let client = session.client else {
            status = (String(localized: "settings.roomKeys.cryptoNotAvailable"), true)
            passphrase = ""
            confirm = ""
            return
        }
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

    private func cleanExport() {
        if let exported { try? FileManager.default.removeItem(at: exported) }
        exported = nil
    }

    private func runImport() async {
        guard let file = importFile else { return }
        guard let client = session.client else {
            status = (String(localized: "settings.roomKeys.cryptoNotAvailable"), true)
            cancelImport()
            return
        }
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
