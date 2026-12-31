import XCTest
import MudrixCore
@testable import Mudrix

/// A room's packs under both event names, matching Android's `RoomPacksTest`
final class RoomPacksTests: XCTestCase {
    private let older = "im.ponies.room_emotes"
    private let stable = "m.room.image_pack"

    private func image(_ name: String) -> [String: Any] { ["url": "mxc://s/\(name)"] }

    func testAPackUnderBothNamesIsOnePack() {
        let packs = RoomPacks.parse([
            [(key: "a", content: ["pack": ["display_name": "Older"], "images": ["cat": image("cat")]])],
            [
                (key: "a", content: ["pack": ["display_name": "Final", "attribution": "me"],
                                     "images": ["cat": image("old"), "dog": image("dog")]]),
                (key: "b", content: ["images": ["fox": image("fox")]]),
            ],
        ])
        XCTAssertEqual(Set(packs.map(\.key)), ["a", "b"])
        let merged = packs.first { $0.key == "a" }?.content ?? [:]
        let expected: [String: Any] = ["pack": ["display_name": "Older", "attribution": "me"],
                                       "images": ["cat": image("cat"), "dog": image("dog")]]
        XCTAssertEqual(JSONValue(any: merged), JSONValue(any: expected))
    }

    func testADeletedPackIsNotListed() {
        let packs = RoomPacks.parse([[(key: "a", content: [:])], [(key: "a", content: ["images": [String: Any]()])]])
        XCTAssertTrue(packs.isEmpty)
    }

    @MainActor
    func testSavingAgainSendsOnlyTheNameThatFailed() async throws {
        struct Refused: Error {}
        let content = JSONValue(any: ["images": [String: Any]()])
        var server: [String: JSONValue] = [:]
        do {
            try await RoomPacks.save(content, current: { server[$0] }, send: { type in
                if type == self.stable { throw Refused() }
                server[type] = content
            })
            XCTFail("the refusal was swallowed")
        } catch is Refused {}

        var sent: [String] = []
        try await RoomPacks.save(content, current: { server[$0] }, send: { type in
            sent.append(type)
            server[type] = content
        })
        XCTAssertEqual(sent, [stable])
        XCTAssertEqual(Set(server.keys), [older, stable])
    }
}
