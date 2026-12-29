import XCTest
@testable import Mudrix

/// Custom cosmetics uploaded into the personal pack (P2), as the web's `uploadUser*` / `deleteUser*`
final class CosmeticUploadTests: XCTestCase {
    func testEachKindHasItsOwnUsage() {
        XCTAssertEqual(CosmeticUpload.usage(of: .decoration), "profile_decoration")
        XCTAssertEqual(CosmeticUpload.usage(of: .effect), "profile_effect")
        XCTAssertEqual(CosmeticUpload.usage(of: .nameplate), "nameplate")
        XCTAssertEqual(CosmeticUpload.usage(of: .profileFrame), "profile_frame")
    }

    private func bytes(_ head: [UInt8], padding: Int = 20) -> Data {
        Data(head + [UInt8](repeating: 0, count: padding))
    }

    func testTheTypeComesFromTheFirstBytes() {
        XCTAssertEqual(CosmeticUpload.mimetype(of: bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])), "image/png")
        XCTAssertEqual(CosmeticUpload.mimetype(of: Data("GIF89a".utf8) + Data(count: 20)), "image/gif")
        XCTAssertEqual(CosmeticUpload.mimetype(of: Data("GIF87a".utf8) + Data(count: 20)), "image/gif")
        XCTAssertEqual(CosmeticUpload.mimetype(of: Data("RIFF".utf8) + Data(count: 4) + Data("WEBP".utf8) + Data(count: 8)),
                       "image/webp")
    }

    func testOtherTypesAreNotTaken() {
        XCTAssertNil(CosmeticUpload.mimetype(of: bytes([0xFF, 0xD8, 0xFF, 0xE0])))
        XCTAssertNil(CosmeticUpload.mimetype(of: Data("RIFF".utf8) + Data(count: 4) + Data("WAVE".utf8)))
        XCTAssertNil(CosmeticUpload.mimetype(of: Data("RIFF".utf8) + Data(count: 4) + Data("WEB".utf8)))
        XCTAssertNil(CosmeticUpload.mimetype(of: Data()))
    }

    func testTheTypeIsReadFromASliceToo() {
        let whole = Data([0, 0]) + bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        XCTAssertEqual(CosmeticUpload.mimetype(of: whole.dropFirst(2)), "image/png")
    }

    func testLimitsPerKind() {
        XCTAssertEqual(CosmeticUpload.maxMegabytes(of: .decoration), 10)
        XCTAssertEqual(CosmeticUpload.maxMegabytes(of: .nameplate), 10)
        XCTAssertEqual(CosmeticUpload.maxMegabytes(of: .effect), 15)
        XCTAssertEqual(CosmeticUpload.maxMegabytes(of: .profileFrame), 15)
        XCTAssertEqual(CosmeticUpload.maxBytes(of: .effect), 15 * 1024 * 1024)
    }

    func testChecks() {
        XCTAssertNil(CosmeticUpload.check(mimetype: "image/png", size: 1000, kind: .decoration))
        XCTAssertEqual(CosmeticUpload.check(mimetype: nil, size: 1000, kind: .decoration), .unsupported)
        let tenMB = 10 * 1024 * 1024
        XCTAssertNil(CosmeticUpload.check(mimetype: "image/png", size: tenMB, kind: .nameplate))
        XCTAssertEqual(CosmeticUpload.check(mimetype: "image/png", size: tenMB + 1, kind: .nameplate), .tooLarge)
        XCTAssertEqual(CosmeticUpload.check(mimetype: "image/png", size: tenMB + 1, kind: .decoration), .tooLarge)
        XCTAssertNil(CosmeticUpload.check(mimetype: "image/gif", size: tenMB + 1, kind: .effect))
        XCTAssertNil(CosmeticUpload.check(mimetype: "image/gif", size: 15 * 1024 * 1024, kind: .profileFrame))
        XCTAssertEqual(CosmeticUpload.check(mimetype: "image/gif", size: 15 * 1024 * 1024 + 1, kind: .profileFrame), .tooLarge)
    }

    func testWearingMeansTheProfileHoldsThatUrl() {
        XCTAssertTrue(CosmeticUpload.isWearing(.id("mxc://s/a"), url: "mxc://s/a"))
        XCTAssertTrue(CosmeticUpload.isWearing(.nameplate(url: "mxc://s/a", palette: "teal"), url: "mxc://s/a"))
        XCTAssertFalse(CosmeticUpload.isWearing(.id("mxc://s/b"), url: "mxc://s/a"))
        XCTAssertFalse(CosmeticUpload.isWearing(nil, url: "mxc://s/a"))
    }

    func testAddingToNoPackMakesThePersonalPack() {
        let added = try! CosmeticUpload.adding(to: nil, kind: .decoration, fileName: "Cat Ears.png", url: "mxc://s/a",
                                               mimetype: "image/png")
        XCTAssertEqual(added.shortcode, "cat_ears")
        XCTAssertEqual(added.name, "Cat Ears")
        let pack = added.content["pack"] as? [String: Any]
        XCTAssertEqual(pack?["display_name"] as? String, "personal")
        let images = added.content["images"] as? [String: Any]
        let entry = images?["cat_ears"] as? [String: Any]
        XCTAssertEqual(entry?["url"] as? String, "mxc://s/a")
        XCTAssertEqual(entry?["usage"] as? [String], ["profile_decoration"])
        XCTAssertEqual(entry?["body"] as? String, "Cat Ears")
        XCTAssertEqual(entry?["mimetype"] as? String, "image/png")
    }

    func testAnExistingPackAndItsImagesAreKeptAndTheShortcodeIsMadeUnique() {
        let existing: [String: Any] = [
            "pack": ["display_name": "mine", "usage": ["emoticon"]] as [String: Any],
            "images": ["glow": ["url": "mxc://s/old", "body": "glow"] as [String: Any]],
        ]
        let added = try! CosmeticUpload.adding(to: existing, kind: .effect, fileName: "glow.gif", url: "mxc://s/new",
                                               mimetype: "image/gif")
        XCTAssertEqual(added.shortcode, "glow_1")
        XCTAssertEqual(((added.content["pack"] as? [String: Any])?["display_name"]) as? String, "mine")
        XCTAssertEqual((added.content["images"] as? [String: Any])?.count, 2)
    }

    func testAFileNameWithNothingUsableFallsBackToTheKind() {
        let added = try! CosmeticUpload.adding(to: nil, kind: .profileFrame, fileName: "???.png", url: "mxc://s/a",
                                               mimetype: "image/png")
        XCTAssertEqual(added.shortcode, "frame")
    }

    /// A personal pack as another client may have left it: emoji, stickers, a cosmetic and fields this app does not know
    private var fullPack: [String: Any] {
        [
            "pack": ["display_name": "mine", "usage": ["emoticon"], "avatar_url": "mxc://s/pack"] as [String: Any],
            "images": [
                "smile": ["url": "mxc://s/smile", "body": "smile", "info": ["w": 32.0, "mimetype": "image/png"] as [String: Any],
                          "x.other": ["kept": true] as [String: Any]] as [String: Any],
                "cat": ["url": "mxc://s/cat", "body": "cat", "usage": ["profile_decoration"], "mimetype": "image/png",
                        "info": ["palette": "teal"] as [String: Any]] as [String: Any],
            ] as [String: Any],
            "org.example.extra": ["a": [1.0, 2.0]] as [String: Any],
        ]
    }

    private func entry(_ content: [String: Any]?, _ shortcode: String) -> [String: Any]? {
        (content?["images"] as? [String: Any])?[shortcode] as? [String: Any]
    }

    func testAddingKeepsOtherImagesAndUnknownFields() throws {
        let added = try CosmeticUpload.adding(to: fullPack, kind: .nameplate, fileName: "plate.webp", url: "mxc://s/plate",
                                              mimetype: "image/webp")
        XCTAssertEqual(entry(added.content, "plate")?["usage"] as? [String], ["nameplate"])
        XCTAssertEqual(entry(added.content, "plate")?["mimetype"] as? String, "image/webp")
        XCTAssertEqual(NSDictionary(dictionary: entry(added.content, "smile") ?? [:]),
                       NSDictionary(dictionary: entry(fullPack, "smile") ?? [:]))
        XCTAssertEqual(NSDictionary(dictionary: entry(added.content, "cat") ?? [:]),
                       NSDictionary(dictionary: entry(fullPack, "cat") ?? [:]))
        XCTAssertEqual((added.content["pack"] as? [String: Any])?["avatar_url"] as? String, "mxc://s/pack")
        XCTAssertEqual(NSDictionary(dictionary: added.content["org.example.extra"] as? [String: Any] ?? [:]),
                       NSDictionary(dictionary: ["a": [1.0, 2.0]]))
    }

    func testAnImageListThatIsNotAnObjectIsNeverReplaced() {
        let odd: [String: Any] = ["pack": ["display_name": "x"] as [String: Any], "images": ["not", "an", "object"]]
        XCTAssertThrowsError(try CosmeticUpload.adding(to: odd, kind: .effect, fileName: "a.gif", url: "mxc://s/a",
                                                       mimetype: "image/gif"))
        XCTAssertThrowsError(try CosmeticUpload.renaming(shortcode: "a", to: "b", in: odd))
        XCTAssertThrowsError(try CosmeticUpload.removing(shortcode: "a", from: odd))
    }

    func testRenameChangesOnlyTheBody() throws {
        let renamed = try XCTUnwrap(try CosmeticUpload.renaming(shortcode: "cat", to: "  Big cat ", in: fullPack))
        var expected = try XCTUnwrap(entry(fullPack, "cat"))
        expected["body"] = "Big cat"
        XCTAssertEqual(NSDictionary(dictionary: entry(renamed, "cat") ?? [:]), NSDictionary(dictionary: expected))
        XCTAssertEqual(NSDictionary(dictionary: entry(renamed, "smile") ?? [:]),
                       NSDictionary(dictionary: entry(fullPack, "smile") ?? [:]))
        XCTAssertEqual((renamed["images"] as? [String: Any])?.keys.sorted(), ["cat", "smile"])
        XCTAssertNotNil(renamed["org.example.extra"])
        XCTAssertEqual((renamed["pack"] as? [String: Any])?["avatar_url"] as? String, "mxc://s/pack")
    }

    func testRenameWritesNothingForNoImageAnEmptyNameOrTheSameName() throws {
        XCTAssertNil(try CosmeticUpload.renaming(shortcode: "none", to: "x", in: fullPack))
        XCTAssertNil(try CosmeticUpload.renaming(shortcode: "cat", to: "   ", in: fullPack))
        XCTAssertNil(try CosmeticUpload.renaming(shortcode: "cat", to: "cat", in: fullPack))
        XCTAssertNil(try CosmeticUpload.renaming(shortcode: "cat", to: "x", in: nil))
    }

    func testRemovingTakesOutOnlyThatImageAndKeepsTheRest() throws {
        let after = try XCTUnwrap(try CosmeticUpload.removing(shortcode: "cat", from: fullPack))
        XCTAssertEqual((after["images"] as? [String: Any])?.keys.sorted(), ["smile"])
        XCTAssertEqual(NSDictionary(dictionary: entry(after, "smile") ?? [:]),
                       NSDictionary(dictionary: entry(fullPack, "smile") ?? [:]))
        XCTAssertNotNil(after["org.example.extra"])
        XCTAssertEqual((after["pack"] as? [String: Any])?["display_name"] as? String, "mine")
        XCTAssertNil(try CosmeticUpload.removing(shortcode: "none", from: fullPack))
        XCTAssertNil(try CosmeticUpload.removing(shortcode: "cat", from: nil))
    }
}
