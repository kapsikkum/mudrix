import Foundation
import MudrixCore

/// Which server the sign-in page talks to and what it answered; the web's `useHomeserver`
@MainActor
final class HomeserverModel: ObservableObject {
    struct Methods: Equatable {
        var info: ServerInfo
        var registration: RegistrationInfo?
        var registrationRateLimited = false
    }

    enum Answer: Equatable {
        case found(Methods)
        case notMatrix
        case unreachable
    }

    private static let lastServerKey = "lastHomeserver"
    private static let typingPause = Duration.milliseconds(500)

    /// What is in the address box
    @Published private(set) var input: String
    /// Goes up to ask about the same address again
    @Published private(set) var attempt = 0
    @Published private(set) var checking = false
    /// What the last server that answered offers. The form follows it while a new address is
    /// checked, so it does not rearrange itself for every half-typed address.
    @Published private(set) var methods: Methods?
    @Published private var result: (address: String, answer: Answer)?
    private var skipsPause = true

    init() {
        input = UserDefaults.standard.string(forKey: Self.lastServerKey) ?? HomeserverAddress.popular[0]
    }

    /// The address to hand to the core, as typed
    var address: String { input.trimmingCharacters(in: .whitespacesAndNewlines) }
    var host: String { HomeserverAddress.display(input) }
    var serverName: String { HomeserverAddress.serverName(input) }
    var isComplete: Bool { HomeserverAddress.isComplete(input) }

    /// The answer for the address in the box, once it is in
    var answer: Answer? {
        guard let result, result.address == address else { return nil }
        return result.answer
    }

    func type(_ value: String) {
        guard value != input else { return }
        input = value
    }

    func pick(_ server: String) {
        guard server != input else { return }
        skipsPause = true
        input = server
    }

    func retry() {
        skipsPause = true
        result = nil
        attempt += 1
    }

    func remember() {
        UserDefaults.standard.set(host, forKey: Self.lastServerKey)
    }

    /// Asks the server; the view restarts this whenever the address changes
    func check(with session: MatrixSession) async {
        let address = address
        guard isComplete, answer == nil else {
            checking = false
            return
        }
        checking = true
        if !skipsPause { try? await Task.sleep(for: Self.typingPause) }
        guard !Task.isCancelled else { return }
        skipsPause = false
        let answer = await ask(address, session)
        guard !Task.isCancelled else { return }
        if case .found(let found) = answer { methods = found }
        result = (address, answer)
        checking = false
    }

    private func ask(_ address: String, _ session: MatrixSession) async -> Answer {
        do {
            var found = Methods(info: try await session.discover(address))
            do {
                found.registration = try await MudrixClient.registrationInfo(server: found.info.homeserverUrl)
            } catch let error as WizardError {
                found.registrationRateLimited = error.errcode == "M_LIMIT_EXCEEDED"
            } catch {}
            return .found(found)
        } catch let error as WizardError where error.code == "notMatrix" {
            return .notMatrix
        } catch {
            return .unreachable
        }
    }
}
