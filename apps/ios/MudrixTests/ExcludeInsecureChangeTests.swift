import XCTest
@testable import Mudrix

final class ExcludeInsecureChangeTests: XCTestCase {
    func testTogglingDoesNotChangeTheSavedValueYet() {
        let change = ExcludeInsecureChange(saved: false).toggling(to: true)
        XCTAssertTrue(change.needsReload)
        XCTAssertFalse(change.saved)
        XCTAssertTrue(change.pending)
    }

    func testCancelRestoresTheSavedValue() {
        XCTAssertFalse(ExcludeInsecureChange(saved: false, pending: true).afterCancel)
        XCTAssertTrue(ExcludeInsecureChange(saved: true, pending: false).afterCancel)
    }

    func testReloadNowPersistsThePendingValue() {
        XCTAssertTrue(ExcludeInsecureChange(saved: false, pending: true).afterConfirm)
        XCTAssertFalse(ExcludeInsecureChange(saved: true, pending: false).afterConfirm)
    }

    func testTogglingBackNeedsNoReload() {
        let change = ExcludeInsecureChange(saved: true).toggling(to: false).toggling(to: true)
        XCTAssertFalse(change.needsReload)
    }
}
