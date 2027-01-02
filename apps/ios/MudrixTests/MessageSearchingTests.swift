import XCTest
import MudrixCore
@testable import Mudrix

final class MessageSearchingTests: XCTestCase {
    private let whole = SearchReach(partialRooms: 0, undecryptable: 0, serverFailed: false)

    private func search(_ ids: [String], reach: SearchReach? = nil) -> MessageSearch {
        MessageSearch(hits: ids.map { SearchHit(roomId: "!r:x", eventId: $0, sender: "@ann:x", body: $0, timestamp: 1) },
                      more: false, reach: reach)
    }

    private func marked(_ text: String, _ query: String) -> [String] {
        text.matches(of: query).map { String(text[$0]) }
    }

    func testAPhraseIsMarkedAsOneMatchWithoutRegardToCaseAndAccents() {
        XCTAssertEqual(marked("Café au lait, cafe AU soir", "cafe au"), ["Café au", "cafe AU"])
    }

    func testWordsApartFromEachOtherAreMarkedOneByOne() {
        XCTAssertEqual(marked("tea that is green", "green  tea"), ["tea", "green"])
        XCTAssertEqual(marked("a steam train", "team steam"), ["steam"])
        XCTAssertEqual(marked("anything", " "), [])
    }

    func testEveryWordIsNeededInAnyOrder() {
        XCTAssertTrue("Tea that is GREEN".hasEveryWord(of: "green tea"))
        XCTAssertFalse("Tea that is black".hasEveryWord(of: "green tea"))
    }

    func testALongMessageIsCutAroundItsFirstMatch() {
        let body = String(repeating: "x", count: 200) + " tea " + String(repeating: "y", count: 100) + " green"
        XCTAssertEqual(body.snippet(around: "green tea", radius: 10), "…xxxxxxxxx tea yyyyyyyyy…")
        XCTAssertEqual("short".snippet(around: "none"), "short")
    }

    func testLoadingMoreKeepsTheListUntilTheLongerOneIsComplete() {
        let tea = MessageSearchRequest(term: "tea")
        let more = MessageSearchRequest(term: "tea", limit: 100)
        let first = MessageResults().then(tea, search(["a", "b"], reach: whole))
        XCTAssertFalse(first.isSearching(tea))
        XCTAssertTrue(first.isSearching(more))
        let partial = first.then(more, search(["a"]))
        XCTAssertEqual(partial.hits(for: more).count, 2)
        XCTAssertTrue(partial.isSearching(more))
        let longer = partial.then(more, search(["a", "b", "c"], reach: whole))
        XCTAssertEqual(longer.hits(for: more).count, 3)
        XCTAssertFalse(longer.isSearching(more))
    }

    func testAnotherWordShowsItsResultsAsTheyComeIn() {
        let green = MessageSearchRequest(term: "green")
        let tea = MessageResults().then(MessageSearchRequest(term: "tea"), search(["a"], reach: whole))
        XCTAssertEqual(tea.hits(for: green), [])
        XCTAssertNil(tea.reach(for: green))
        let found = tea.then(green, search(["c"]))
        XCTAssertEqual(found.hits(for: green).map(\.eventId), ["c"])
        XCTAssertTrue(found.isSearching(green))
    }

    func testASearchSaysWhatItCouldNotLookAt() {
        XCTAssertEqual(whole.notes { _ in "" }, [])
        let partial = SearchReach(partialRooms: 1, since: 5000, undecryptable: 2, serverFailed: true)
        var dates: [Date] = []
        let notes = partial.notes { date in
            dates.append(date)
            return "then"
        }
        XCTAssertEqual(notes.count, 3)
        XCTAssertEqual(dates, [Date(timeIntervalSince1970: 5)])
    }

    func testAHitIsNamedAfterItsPersonaThenItsSender() {
        var hit = search(["a"]).hits[0]
        XCTAssertEqual(hit.displaySender, "ann")
        hit.senderName = "Ann"
        XCTAssertEqual(hit.displaySender, "Ann")
    }
}
