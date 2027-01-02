import XCTest
@testable import Mudrix

final class RecentSearchesTests: XCTestCase {
    func testTheNewestSearchComesFirstWithoutItsSpaces() {
        XCTAssertEqual(RecentSearches.adding(" tea ", to: ["milk"]), ["tea", "milk"])
    }

    func testSearchingAgainMovesASearchToTheTop() {
        XCTAssertEqual(RecentSearches.adding("Tea", to: ["milk", "tea"]), ["Tea", "milk"])
    }

    func testASingleCharacterIsNotKept() {
        XCTAssertEqual(RecentSearches.adding("t ", to: ["milk"]), ["milk"])
    }

    func testOnlyTheLastEightAreKept() {
        let terms = (1...10).reduce([]) { RecentSearches.adding("term \($1)", to: $0) }
        XCTAssertEqual(terms, (3...10).reversed().map { "term \($0)" })
    }

    func testEachAccountHasItsOwnAndSigningOutRemovesThem() {
        let (ann, bob) = ("@ann:recents.test", "@bob:recents.test")
        defer { [ann, bob].forEach(RecentSearches.forget) }
        RecentSearches.add("tea", for: ann)
        RecentSearches.add("milk", for: bob)
        XCTAssertEqual(RecentSearches.all(for: ann), ["tea"])
        RecentSearches.forget(ann)
        XCTAssertEqual(RecentSearches.all(for: ann), [])
        XCTAssertEqual(RecentSearches.all(for: bob), ["milk"])
        XCTAssertEqual(RecentSearches.all(for: nil), [])
    }
}
