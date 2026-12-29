import XCTest
import MudrixCore
@testable import Mudrix

final class RecentEmojiTests: XCTestCase {
    private func json(_ text: String) -> JSONValue {
        (try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))) ?? .null
    }

    func testPicksAreAppliedToTheListItIsGiven() {
        let server = RecentEmoji.parse(json(#"{"recent_emoji":[{"emoji":"a","total":2},{"emoji":"b","total":1}]}"#))
        var list = RecentEmoji.using(server, emoji: "b", label: "bee", url: nil)
        list = RecentEmoji.using(list, emoji: "c", label: "sea", url: nil)
        XCTAssertEqual(list.map(\.emoji), ["c", "b", "a"])
        XCTAssertEqual(list.first { $0.emoji == "b" }?.total, 2)
        XCTAssertEqual(list.first { $0.emoji == "a" }?.total, 2)
    }

    func testAMissingListIsEmptyAndTheContentRoundTrips() {
        XCTAssertEqual(RecentEmoji.parse(nil), [])
        let list = [RecentEmoji.Entry(emoji: "a", label: "ay", url: nil, total: 3)]
        XCTAssertEqual(RecentEmoji.parse(RecentEmoji.content(list)), list)
    }
}
