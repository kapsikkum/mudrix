import XCTest
@testable import Mudrix

final class HomeserverAddressTests: XCTestCase {
    func testOnlyAsksAboutAFinishedAddress() {
        for address in ["matrix.org", " https://chat.example.org:8448 ", "localhost", "http://127.0.0.1:6167", "[::1]:8448"] {
            XCTAssertTrue(HomeserverAddress.isComplete(address), address)
        }
        for address in ["", "matrix", "matrix.", "matrix.o", "127.0.0", "300.1.1.1", "ftp://example.org"] {
            XCTAssertFalse(HomeserverAddress.isComplete(address), address)
        }
    }

    func testShowsAddressesAsPeopleWriteThem() {
        XCTAssertEqual(HomeserverAddress.display("https://Matrix.org/"), "matrix.org")
        XCTAssertEqual(HomeserverAddress.display("http://127.0.0.1:6167"), "http://127.0.0.1:6167")
        XCTAssertEqual(HomeserverAddress.display("example.org:8448"), "example.org:8448")
    }

    func testServerNameKeepsThePort() {
        XCTAssertEqual(HomeserverAddress.serverName("https://Example.org:8448/path"), "example.org:8448")
        XCTAssertEqual(HomeserverAddress.serverName(""), "")
    }
}

final class PasswordRulesTests: XCTestCase {
    func testStrength() {
        XCTAssertEqual(PasswordRules.strength(of: "abc"), .weak)
        XCTAssertEqual(PasswordRules.strength(of: "abcdefgh"), .weak)
        XCTAssertEqual(PasswordRules.strength(of: "abcdefg1"), .okay)
        XCTAssertEqual(PasswordRules.strength(of: "Abcdefg1!"), .strong)
        XCTAssertEqual(PasswordRules.strength(of: "abcdefghijklm1"), .strong)
    }

    func testAllRulesAreNeededForAReset() {
        XCTAssertTrue(PasswordRules.isValid("Abcdefg1!"))
        XCTAssertFalse(PasswordRules.isValid("Abcdefg1"))
    }
}
