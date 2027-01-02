import MudrixCore
import SwiftUI
import UIKit

/// Runs upgrades for as long as the app does, whatever page they were started from
@MainActor
final class SpaceUpgradeRunner: ObservableObject {
    static let shared = SpaceUpgradeRunner()

    /// Spaces something is being done to
    @Published private(set) var busy: Set<String> = []

    /// Starts an upgrade, or continues one that stopped; `onDone` closes what belongs to the old space
    func upgrade(_ client: MudrixClient, spaceId: String, version: String? = nil, onDone: @escaping @MainActor () -> Void = {}) {
        run(spaceId, failure: { SpaceUpgrades.failure($0).text }) {
            let result = try await client.upgradeSpace(spaceId: spaceId, version: version)
            onDone()
            if SpaceUpgrades.missing(result).isEmpty && result.toInvite == 0 {
                CopyToast.shared.show(L10n.format("space.upgrade.done"))
                return
            }
            // A page that is still closing can't show the result
            try? await Task.sleep(for: .milliseconds(700))
            self.tell(result, client: client)
        }
    }

    /// Gives up an upgrade that stopped before the switch, or leaves a copy nobody uses
    func discard(_ client: MudrixClient, spaceId: String) {
        run(spaceId, failure: { SpaceUpgrades.failure($0).text }) {
            try await client.discardSpaceUpgrade(spaceId: spaceId)
        }
    }

    func join(_ client: MudrixClient, spaceId: String) {
        run(spaceId, failure: { L10n.format("common.joinFailed", $0.localizedDescription) }) {
            _ = try await client.joinUpgradedRoom(roomId: spaceId)
        }
    }

    func invite(_ client: MudrixClient, newSpaceId: String) {
        run(newSpaceId, failure: { L10n.format("common.error", $0.localizedDescription) }) {
            let failed = try await client.inviteFromUpgradedSpace(spaceId: newSpaceId)
            if failed > 0 {
                CopyToast.shared.show(L10n.format("space.upgrade.inviteFailed", "\(failed)"), .error)
            } else {
                CopyToast.shared.show(L10n.format("space.upgrade.invited"))
            }
        }
    }

    private func run(_ spaceId: String, failure: @escaping @MainActor (Error) -> String,
                     _ work: @escaping @MainActor () async throws -> Void) {
        guard !busy.contains(spaceId) else { return }
        busy.insert(spaceId)
        let background = BackgroundWork("space upgrade")
        Task {
            do {
                try await work()
            } catch {
                CopyToast.shared.show(failure(error), .error)
            }
            busy.remove(spaceId)
            background.end()
        }
    }

    /// Shows what couldn't be moved, and offers to invite the members. The page it started from is gone by then.
    private func tell(_ result: SpaceUpgrade, client: MudrixClient) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first,
              var top = scene.keyWindow?.rootViewController else { return }
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }

        let missing = SpaceUpgrades.missing(result).map(\.text)
        let offer = result.toInvite > 0 ? [L10n.format("space.upgrade.invite", "\(result.toInvite)")] : []
        let alert = UIAlertController(title: L10n.format(missing.isEmpty ? "space.upgrade.done" : "space.upgrade.incomplete"),
                                      message: (missing + offer).joined(separator: "\n\n"), preferredStyle: .alert)
        if result.toInvite > 0 {
            alert.addAction(UIAlertAction(title: L10n.format("common.close"), style: .cancel))
            alert.addAction(UIAlertAction(title: L10n.format("space.upgrade.inviteAction"), style: .default) { _ in
                MainActor.assumeIsolated { SpaceUpgradeRunner.shared.invite(client, newSpaceId: result.roomId) }
            })
        } else {
            alert.addAction(UIAlertAction(title: L10n.format("common.ok"), style: .cancel))
        }
        top.present(alert, animated: true)
    }
}

/// A space's version, upgrading it for who may, and the members who can still be invited
struct SpaceUpgradeSection: View {
    let spaceId: String
    let currentVersion: String
    @ObservedObject var roomList: RoomListModel
    /// Closes the old space's pages
    let onUpgraded: () -> Void

    @ObservedObject private var runner = SpaceUpgradeRunner.shared
    @Environment(\.theme) private var theme
    @State private var info: SpaceUpgradeInfo?
    @State private var chosen: String?
    @State private var confirming: SpaceVersion?

    private var state: SpaceUpgradeState? { roomList.upgradeState(of: spaceId) }
    private var busy: Bool { runner.busy.contains(spaceId) }

    /// The version picked, or else the recommended one; nil when there is nothing to upgrade to
    private var target: SpaceVersion? {
        guard state == nil, let versions = info?.versions else { return nil }
        return versions.first { $0.version == chosen } ?? versions.first { $0.recommended }
    }

    var body: some View {
        if let state {
            Section { SpaceUpgradeNotice(spaceId: spaceId, state: state, client: roomList.client) }
        }
        Section {
            Text(L10n.format("room.upgrade.currentVersion", info?.version ?? currentVersion))
                .task(id: [state?.rawValue ?? "", busy ? "busy" : ""]) { await load() }
            if let target {
                versionPicker(target)
                upgradeButton(target)
            }
            if let toInvite = info?.toInvite, toInvite > 0 {
                Text(L10n.format("space.upgrade.invite", "\(toInvite)"))
                Button { runner.invite(roomList.client, newSpaceId: spaceId) } label: {
                    Label(String(localized: "space.upgrade.inviteAction"), image: "ph-user-plus-regular")
                }
                .disabled(busy)
            }
        } header: {
            Text(String(localized: "space.upgrade.title")).settingsFootnote()
        } footer: {
            if target != nil {
                Text(String(localized: "space.upgrade.note")).font(.wizard(WZ.FontSize.sm))
            }
        }
    }

    @ViewBuilder
    private func versionPicker(_ target: SpaceVersion) -> some View {
        if let versions = info?.versions, versions.count > 1 {
            MenuPicker(selection: Binding<String>(get: { target.version }, set: { chosen = $0 }),
                       options: versions.map { ($0.version, Text(verbatim: label($0))) }) {
                Text(String(localized: "space.upgrade.version"))
                    .font(.wizard(WZ.FontSize.lg))
                    .foregroundStyle(theme.textPrimary)
            }
            .disabled(busy)
        }
    }

    private func upgradeButton(_ target: SpaceVersion) -> some View {
        Button { confirming = target } label: {
            Label(String(localized: "space.upgrade.title"), image: "ph-arrow-circle-up-regular")
        }
        .disabled(busy)
        .alert(confirmTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
               presenting: confirming) { version in
            Button(String(localized: "space.upgrade.title")) {
                runner.upgrade(roomList.client, spaceId: spaceId, version: version.version, onDone: onUpgraded)
            }
            Button(String(localized: "common.cancel"), role: .cancel) {}
        } message: { version in
            Text(verbatim: warning(version))
        }
    }

    private var confirmTitle: String {
        let name = roomList.allSpaces.first { $0.id == spaceId }?.name ?? spaceId
        return L10n.format("space.upgrade.confirmTitle", name, confirming?.version ?? "")
    }

    private func warning(_ version: SpaceVersion) -> String {
        guard let info else { return "" }
        return SpaceUpgrades.warning(info, version: version).map(\.text).joined(separator: "\n\n")
    }

    private func label(_ version: SpaceVersion) -> String {
        version.recommended ? L10n.format("space.upgrade.recommended", version.version) : version.version
    }

    private func load() async {
        if let loaded = try? await roomList.client.spaceUpgradeInfo(spaceId: spaceId) { info = loaded }
    }
}

/// What an upgrade left to do in a space: join the new one, or finish one that stopped
struct SpaceUpgradeNotice: View {
    let spaceId: String
    let state: SpaceUpgradeState
    let client: MudrixClient

    @ObservedObject private var runner = SpaceUpgradeRunner.shared
    @Environment(\.theme) private var theme
    @State private var discarding = false

    var body: some View {
        VStack(alignment: .leading, spacing: WZ.Space.space4) {
            Text(message)
                .font(.wizard(WZ.FontSize.md))
                .foregroundStyle(theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            if state == .running || runner.busy.contains(spaceId) {
                ProgressView().tint(theme.accent).frame(maxWidth: .infinity)
            } else {
                HStack(spacing: WZ.Space.space4) { actions }
                    .buttonStyle(SecondaryButtonStyle())
            }
        }
        .padding(.vertical, WZ.Space.space2)
    }

    private var message: String {
        switch state {
        case .moved: return String(localized: "space.upgrade.moved")
        case .running: return String(localized: "space.upgrade.running")
        case .unfinished: return String(localized: "space.upgrade.unfinished")
        case .finishing: return String(localized: "space.upgrade.finishing")
        case .unused: return String(localized: "space.upgrade.unused")
        }
    }

    @ViewBuilder
    private var actions: some View {
        switch state {
        case .moved:
            Button(String(localized: "common.join")) { runner.join(client, spaceId: spaceId) }
        case .unfinished:
            Button(String(localized: "space.upgrade.discard")) { discarding = true }
                .alert(String(localized: "space.upgrade.discard"), isPresented: $discarding) {
                    Button(String(localized: "space.upgrade.discard"), role: .destructive) {
                        runner.discard(client, spaceId: spaceId)
                    }
                    Button(String(localized: "common.close"), role: .cancel) {}
                } message: {
                    Text(String(localized: "space.upgrade.discardConfirm"))
                }
            continueButton
        case .finishing:
            continueButton
        case .unused:
            Button(String(localized: "common.leave")) { runner.discard(client, spaceId: spaceId) }
        case .running:
            EmptyView()
        }
    }

    private var continueButton: some View {
        Button(String(localized: "common.continue")) { runner.upgrade(client, spaceId: spaceId) }
    }
}

extension RoomListModel {
    /// What an upgrade left to do in a space the user is in
    func upgradeState(of spaceId: String) -> SpaceUpgradeState? {
        allSpaces.first { $0.id == spaceId }?.upgrade
    }
}
