import XCTest
@testable import Mudrix

/// The expected indexes come from the web's `avatarColorIndex` (apps/web/src/app/components/Avatar/avatarHue.ts)
final class PlaceholderAvatarTests: XCTestCase {
    func testColourIndexMatchesTheWeb() {
        XCTAssertEqual(PlaceholderAvatar.colorIndex(id: "@alice:example.org", name: ""), 5)
        XCTAssertEqual(PlaceholderAvatar.colorIndex(id: "!room:example.org", name: ""), 7)
        XCTAssertEqual(PlaceholderAvatar.colorIndex(id: nil, name: "Bob"), 4)
        XCTAssertEqual(PlaceholderAvatar.colorIndex(id: "", name: ""), 6)
        XCTAssertEqual(PlaceholderAvatar.colorIndex(id: "😀x", name: ""), 0)
    }

    func testLetterSkipsSigilsAndKeepsCharactersWhole() {
        XCTAssertEqual(PlaceholderAvatar.letter("alice"), "A")
        XCTAssertEqual(PlaceholderAvatar.letter("@alice:example.org"), "A")
        XCTAssertEqual(PlaceholderAvatar.letter("#rust:example.org"), "R")
        XCTAssertEqual(PlaceholderAvatar.letter("😀 party"), "😀")
        XCTAssertEqual(PlaceholderAvatar.letter("élise"), "É")
        XCTAssertEqual(PlaceholderAvatar.letter(""), "?")
    }

    func testUpstreamHatReadsAsTheLogo() {
        XCTAssertEqual(PlaceholderAvatar.style(from: "hat"), .logo)
        XCTAssertEqual(PlaceholderAvatar.style(from: "letter"), .letter)
        XCTAssertNil(PlaceholderAvatar.style(from: "initials"))
    }
}
