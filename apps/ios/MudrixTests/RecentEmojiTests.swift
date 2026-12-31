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

    func testAnImageAddressBecomesAPictureWithAShortName() {
        let list = RecentEmoji.parse(json(#"{"recent_emoji":[{"emoji":"mxc://a/b","total":2},{"emoji":"a","total":1},{"emoji":"mxc://c/b"},{"emoji":"mxc://"}]}"#))
        XCTAssertEqual(list, [
            RecentEmoji.Entry(emoji: ":b:", label: "b", url: "mxc://a/b", total: 2),
            RecentEmoji.Entry(emoji: "a", label: nil, url: nil, total: 1),
        ])
    }

    func testAnImageAddressCountsForTheEmojiThatHasThePicture() {
        let list = RecentEmoji.parse(json(#"{"recent_emoji":[{"emoji":"mxc://a/b","total":3},{"emoji":":cat:","label":"cat","url":"mxc://a/b","total":1}]}"#))
        XCTAssertEqual(list, [RecentEmoji.Entry(emoji: ":cat:", label: "cat", url: "mxc://a/b", total: 3)])
    }
}
