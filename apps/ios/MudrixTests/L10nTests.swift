import XCTest
@testable import Mudrix

final class L10nTests: XCTestCase {
    func testANumberGivenForTextIsWrittenOut() {
        XCTAssertEqual(L10n.filled("Show all (%1$@)", [26]), "Show all (26)")
        XCTAssertEqual(L10n.filled("%1$@ of %2$@", ["1", Int64(3)]), "1 of 3")
    }

    func testTextAndCountsStayAsTheyAre() {
        XCTAssertEqual(L10n.filled("%2$@ and %1$lld others", [4, "Alice"]), "Alice and 4 others")
        XCTAssertEqual(L10n.filled("nothing to fill in", []), "nothing to fill in")
    }
}
