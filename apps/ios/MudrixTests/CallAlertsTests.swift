import XCTest
import MudrixCore
@testable import Mudrix

final class CallAlertsTests: XCTestCase {
    func testAMutedRoomKeepsItsCallQuietButAnyOtherRoomMayAlert() {
        XCTAssertFalse(incomingCallMayAlert(.mute))
        XCTAssertTrue(incomingCallMayAlert(.all))
        XCTAssertTrue(incomingCallMayAlert(.mentions))
        XCTAssertTrue(incomingCallMayAlert(nil))
    }
}
