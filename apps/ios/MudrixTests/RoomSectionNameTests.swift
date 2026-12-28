import XCTest
@testable import Mudrix

final class RoomSectionNameTests: XCTestCase {
    func testEmptyAndWhitespaceNamesCannotBeSaved() {
        XCTAssertFalse(RoomSectionName.canSave(name: ""))
        XCTAssertFalse(RoomSectionName.canSave(name: "   "))
        XCTAssertFalse(RoomSectionName.canSave(name: " \n\t "))
    }

    func testRealNamesCanBeSaved() {
        XCTAssertTrue(RoomSectionName.canSave(name: "Work"))
        XCTAssertTrue(RoomSectionName.canSave(name: " Work "))
        XCTAssertEqual(RoomSectionName.normalized(" Work \n"), "Work")
    }

    func testRenamingToTheSameNameCannotBeSaved() {
        XCTAssertFalse(RoomSectionName.canSave(name: "Work", existingName: "Work"))
        XCTAssertFalse(RoomSectionName.canSave(name: " Work ", existingName: "Work"))
        XCTAssertTrue(RoomSectionName.canSave(name: "Play", existingName: "Work"))
    }
}
