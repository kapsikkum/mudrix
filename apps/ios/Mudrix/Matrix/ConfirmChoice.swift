import Foundation

/// A choice the user made instead of confirming this device. The choice is UX state only: it
/// suppresses the confirmation prompt or banner and never marks the device verified.
///
/// Stored per account with the device it was made on, so a new device or another account asks
/// again. Kept in this app's defaults, not synced to other devices.
enum ConfirmChoice: String, CaseIterable {
    case skipped = "verifySkippedDevice"
    case bannerDismissed = "verificationBannerDismissed"

    /// True only when the stored device is the current, non-blank device
    func matchesDevice(_ storedDevice: String?, deviceId: String) -> Bool {
        !deviceId.isEmpty && storedDevice == deviceId
    }

    func read(_ userId: String, deviceId: String) -> Bool {
        ConfirmChoiceStore().read(self, userId: userId, deviceId: deviceId)
    }

    func write(_ userId: String, deviceId: String) {
        ConfirmChoiceStore().write(self, userId: userId, deviceId: deviceId)
    }

    static func forget(_ userId: String, deviceId: String? = nil) {
        ConfirmChoiceStore().forget(userId, deviceId: deviceId)
    }
}

/// The per-account confirmation choices. The defaults are passed in so the matching, migration
/// and sign-out rules can be tested without the app's shared defaults.
struct ConfirmChoiceStore {
    let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private func key(_ choice: ConfirmChoice, _ userId: String) -> String {
        "\(choice.rawValue)::\(userId)"
    }

    func read(_ choice: ConfirmChoice, userId: String, deviceId: String) -> Bool {
        guard !userId.isEmpty, !deviceId.isEmpty else { return false }
        let storageKey = key(choice, userId)
        if let stored = defaults.string(forKey: storageKey) {
            return choice.matchesDevice(stored, deviceId: deviceId)
        }
        guard choice == .skipped,
              let legacy = defaults.string(forKey: choice.rawValue),
              choice.matchesDevice(legacy, deviceId: deviceId) else { return false }
        // Older versions kept one skip for every account. Adopt it only for the account on the
        // exact device it names, then consume it so no other account can inherit it.
        defaults.set(deviceId, forKey: storageKey)
        defaults.removeObject(forKey: choice.rawValue)
        return true
    }

    func readAll(userId: String, deviceId: String) -> Set<ConfirmChoice> {
        Set(ConfirmChoice.allCases.filter { read($0, userId: userId, deviceId: deviceId) })
    }

    func write(_ choice: ConfirmChoice, userId: String, deviceId: String) {
        guard !userId.isEmpty, !deviceId.isEmpty else { return }
        defaults.set(deviceId, forKey: key(choice, userId))
        if choice == .skipped, defaults.string(forKey: choice.rawValue) == deviceId {
            defaults.removeObject(forKey: choice.rawValue)
        }
    }

    /// Removes the account's choices; the old unkeyed skip too when it names the signing-out device
    func forget(_ userId: String, deviceId: String? = nil) {
        guard !userId.isEmpty else { return }
        for choice in ConfirmChoice.allCases {
            defaults.removeObject(forKey: key(choice, userId))
        }
        if let deviceId, !deviceId.isEmpty,
           defaults.string(forKey: ConfirmChoice.skipped.rawValue) == deviceId {
            defaults.removeObject(forKey: ConfirmChoice.skipped.rawValue)
        }
    }
}
