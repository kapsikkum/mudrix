import XCTest
@testable import Mudrix

final class EmailAddressEntryTests: XCTestCase {
    func testValidAddresses() {
        XCTAssertTrue(EmailAddressEntry.isValid("a@b.example"))
        XCTAssertTrue(EmailAddressEntry.isValid(" first.last+tag@example.com "))
    }

    func testInvalidAddresses() {
        XCTAssertFalse(EmailAddressEntry.isValid(""))
        XCTAssertFalse(EmailAddressEntry.isValid("@"))
        XCTAssertFalse(EmailAddressEntry.isValid("a@"))
        XCTAssertFalse(EmailAddressEntry.isValid("@b.example"))
        XCTAssertFalse(EmailAddressEntry.isValid("a b@example.com"))
        XCTAssertFalse(EmailAddressEntry.isValid("a@@example.com"))
        XCTAssertFalse(EmailAddressEntry.isValid("no-at-sign"))
    }
}
