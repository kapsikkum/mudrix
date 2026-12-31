import XCTest
import MudrixCore
@testable import Mudrix

final class InviteBlockingTests: XCTestCase {
    func testBlockedContentIsRead() {
        XCTAssertTrue(InviteBlocking.isBlocked(.object(["default_action": .string("block")])))
        XCTAssertFalse(InviteBlocking.isBlocked(.object(["default_action": .string("allow")])))
        XCTAssertFalse(InviteBlocking.isBlocked(.object([:])))
        XCTAssertFalse(InviteBlocking.isBlocked(nil))
    }

    func testContentFollowsTheChoice() {
        XCTAssertEqual(InviteBlocking.content(blocked: true), .object(["default_action": .string("block")]))
        XCTAssertEqual(InviteBlocking.content(blocked: false), .object([:]))
    }
}
