import XCTest
@testable import Mudrix

final class ConfirmChoiceTests: XCTestCase {
    private var suiteName: String!
    private var defaults: UserDefaults!
    private var store: ConfirmChoiceStore!

    override func setUp() {
        super.setUp()
        suiteName = "ConfirmChoiceTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
        defaults.removePersistentDomain(forName: suiteName)
        store = ConfirmChoiceStore(defaults: defaults)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        store = nil
        suiteName = nil
        super.tearDown()
    }

    func testChoiceIsPerAccountAndDevice() {
        store.write(.skipped, userId: "@alice:x", deviceId: "alice-phone")
        store.write(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone")

        XCTAssertTrue(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertTrue(store.read(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone"))
        // Another device of the same account asks again
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-new-phone"))
        XCTAssertFalse(store.read(.bannerDismissed, userId: "@alice:x", deviceId: "alice-new-phone"))
        // Another account on the same device asks again
        XCTAssertFalse(store.read(.skipped, userId: "@bob:x", deviceId: "alice-phone"))
        XCTAssertFalse(store.read(.bannerDismissed, userId: "@bob:x", deviceId: "alice-phone"))
        XCTAssertEqual(store.readAll(userId: "@alice:x", deviceId: "alice-phone"), [.skipped, .bannerDismissed])
    }

    func testSkippingOneAccountDoesNotOverwriteAnother() {
        store.write(.skipped, userId: "@alice:x", deviceId: "alice-phone")
        store.write(.skipped, userId: "@bob:x", deviceId: "bob-phone")

        // Both keeps its own device; the second skip did not replace the first
        XCTAssertEqual(store.readAll(userId: "@alice:x", deviceId: "alice-phone"), [.skipped])
        XCTAssertEqual(store.readAll(userId: "@bob:x", deviceId: "bob-phone"), [.skipped])
        XCTAssertFalse(store.read(.skipped, userId: "@bob:x", deviceId: "alice-phone"))
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "bob-phone"))
    }

    func testChoicesOfOneKindDoNotLeakIntoTheOther() {
        store.write(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone")
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        store.write(.skipped, userId: "@alice:x", deviceId: "alice-phone")
        XCTAssertTrue(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertTrue(store.read(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone"))
    }

    func testLegacySkipMigratesOnlyForTheExactDeviceAndAccount() {
        defaults.set("alice-phone", forKey: ConfirmChoice.skipped.rawValue)

        // A different device does not inherit the old skip, and the old value stays for the match
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-new-phone"))
        XCTAssertEqual(defaults.string(forKey: ConfirmChoice.skipped.rawValue), "alice-phone")

        // The account whose device matches adopts it and consumes the old unkeyed value
        XCTAssertTrue(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertFalse(store.read(.skipped, userId: "@bob:x", deviceId: "alice-phone"))
        XCTAssertEqual(defaults.string(forKey: "verifySkippedDevice::@alice:x"), "alice-phone")
        XCTAssertNil(defaults.string(forKey: ConfirmChoice.skipped.rawValue))
        // A reload still remembers it for Alice on that device
        XCTAssertTrue(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
    }

    func testLegacySkipDoesNotMigrateToANewDeviceOrBlankDevice() {
        defaults.set("alice-phone", forKey: ConfirmChoice.skipped.rawValue)
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-new-phone"))
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: ""))
        XCTAssertFalse(store.read(.skipped, userId: "", deviceId: "alice-phone"))
        XCTAssertEqual(defaults.string(forKey: ConfirmChoice.skipped.rawValue), "alice-phone")

        defaults.set("", forKey: ConfirmChoice.skipped.rawValue)
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: ""))
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
    }

    func testLegacySkipNeverDismissesTheBanner() {
        defaults.set("alice-phone", forKey: ConfirmChoice.skipped.rawValue)
        XCTAssertTrue(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        // Migrating a skip must not claim the old global banner dismissal (or any banner choice)
        XCTAssertFalse(store.read(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertEqual(store.readAll(userId: "@alice:x", deviceId: "alice-phone"), [.skipped])
    }

    func testOldGlobalBannerDismissalIsIgnored() {
        // Older versions saved one boolean for every account and device
        defaults.set(true, forKey: ConfirmChoice.bannerDismissed.rawValue)
        XCTAssertFalse(store.read(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertFalse(store.read(.bannerDismissed, userId: "@bob:x", deviceId: "bob-phone"))
        XCTAssertEqual(store.readAll(userId: "@alice:x", deviceId: "alice-phone"), [])
    }

    func testSignOutClearsOnlyThatAccountsChoices() {
        store.write(.skipped, userId: "@alice:x", deviceId: "alice-phone")
        store.write(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone")
        store.write(.skipped, userId: "@bob:x", deviceId: "bob-phone")
        defaults.set("bob-phone", forKey: ConfirmChoice.skipped.rawValue)

        store.forget("@alice:x", deviceId: "alice-phone")
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertFalse(store.read(.bannerDismissed, userId: "@alice:x", deviceId: "alice-phone"))
        // Bob's choice and the old skip naming Bob's device survive Alice's sign-out
        XCTAssertTrue(store.read(.skipped, userId: "@bob:x", deviceId: "bob-phone"))
        XCTAssertEqual(defaults.string(forKey: ConfirmChoice.skipped.rawValue), "bob-phone")

        store.forget("@bob:x", deviceId: "bob-phone")
        XCTAssertFalse(store.read(.skipped, userId: "@bob:x", deviceId: "bob-phone"))
        XCTAssertNil(defaults.string(forKey: ConfirmChoice.skipped.rawValue))
    }

    func testStoredChoiceForAnotherDeviceWinsOverLegacyMatch() {
        store.write(.skipped, userId: "@alice:x", deviceId: "alice-old-phone")
        defaults.set("alice-phone", forKey: ConfirmChoice.skipped.rawValue)
        // The keyed record says Alice skipped on a different device, so it must not fall back to legacy
        XCTAssertFalse(store.read(.skipped, userId: "@alice:x", deviceId: "alice-phone"))
        XCTAssertEqual(defaults.string(forKey: ConfirmChoice.skipped.rawValue), "alice-phone")
    }

    func testNewSkipConsumesMatchingLegacyButKeepsAnotherDevicesLegacy() {
        defaults.set("alice-phone", forKey: ConfirmChoice.skipped.rawValue)
        store.write(.skipped, userId: "@alice:x", deviceId: "alice-phone")
        XCTAssertNil(defaults.string(forKey: ConfirmChoice.skipped.rawValue))

        defaults.set("alice-old-phone", forKey: ConfirmChoice.skipped.rawValue)
        store.write(.skipped, userId: "@bob:x", deviceId: "bob-phone")
        XCTAssertEqual(defaults.string(forKey: ConfirmChoice.skipped.rawValue), "alice-old-phone")
    }
}
