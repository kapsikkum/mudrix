import XCTest
@testable import Mudrix

/// What the Cosmetics page lists, searches, shows and names, and the last pick of a kind winning
final class CosmeticCatalogTests: XCTestCase {
    private func item(_ code: String, _ name: String, kind: CosmeticKind = .decoration) -> CosmeticPackItem {
        CosmeticPackItem(shortcode: code, name: name, url: "mxc://s/\(code)", kind: kind, palette: nil, pieces: [])
    }

    private func pack(_ key: String, _ name: String, room: String? = "!r:s", items: [CosmeticPackItem]) -> CosmeticPack {
        CosmeticPack(roomId: room, stateKey: key, displayName: name, attribution: nil, items: items)
    }

    // MARK: Search

    func testNoQueryKeepsEveryItem() {
        let items = [item("a", "Gold Ring"), item("b", "Blue Rain")]
        XCTAssertEqual(CosmeticCatalog.matching(items, query: ""), items)
        XCTAssertEqual(CosmeticCatalog.matching(items, query: "   "), items)
    }

    func testAQueryMatchesItemNamesWithoutCaseOrOuterSpaces() {
        let items = [item("a", "Gold Ring"), item("b", "Blue Rain")]
        XCTAssertEqual(CosmeticCatalog.matching(items, query: "  RING ").map(\.shortcode), ["a"])
        XCTAssertTrue(CosmeticCatalog.matching(items, query: "zzz").isEmpty)
    }

    func testAMatchingPackNameKeepsAllItsItems() {
        let items = [item("a", "Gold Ring"), item("b", "Blue Rain")]
        XCTAssertEqual(CosmeticCatalog.matching(items, packName: "Garden rings", query: "garden"), items)
        XCTAssertEqual(CosmeticCatalog.matching(items, packName: "Garden", query: "rain").map(\.shortcode), ["b"])
    }

    func testTheSearchFieldNeedsMoreThanTwelveItems() {
        XCTAssertFalse(CosmeticCatalog.showsSearch(total: 12))
        XCTAssertTrue(CosmeticCatalog.showsSearch(total: 13))
    }

    func testTheTotalCountsUploadsPacksAndBuiltInOfThatKindOnly() {
        let mine = pack("personal", "personal", room: nil, items: [item("a", "A"), item("n", "N", kind: .nameplate)])
        let room = pack("p", "P", items: [item("b", "B"), item("c", "C")])
        let builtin = [item("ring", "Ring"), item("halo", "Halo"), item("crown", "Crown")]
        XCTAssertEqual(CosmeticCatalog.total(kind: .decoration, uploads: mine, packs: [room], builtin: builtin), 6)
        XCTAssertEqual(CosmeticCatalog.total(kind: .nameplate, uploads: mine, packs: [room], builtin: []), 1)
        XCTAssertEqual(CosmeticCatalog.total(kind: .effect, uploads: nil, packs: [], builtin: []), 0)
    }

    // MARK: Groups

    func testTheLayoutHasEachGroupOfThatKindAndSkipsEmptyPacks() {
        let mine = pack("personal", "personal", room: nil, items: [item("a", "Mine"), item("n", "Plate", kind: .nameplate)])
        let added = pack("added", "Added", items: [item("b", "B")])
        let onlyPlates = pack("plates", "Plates", items: [item("p", "P", kind: .nameplate)])
        let more = pack("more", "More", items: [item("c", "C")])
        let layout = CosmeticCatalog.layout(kind: .decoration, query: "", uploads: mine, added: [added, onlyPlates],
                                            more: [more], builtin: [item("ring", "Ring")])
        XCTAssertEqual(layout.uploads.map(\.shortcode), ["a"])
        XCTAssertTrue(layout.showsUploads)
        XCTAssertTrue(layout.showsUploadTile)
        XCTAssertEqual(layout.added.map(\.pack.stateKey), ["added"])
        XCTAssertEqual(layout.builtin.map(\.shortcode), ["ring"])
        XCTAssertEqual(layout.more.map(\.pack.stateKey), ["more"])
        XCTAssertFalse(layout.isEmpty)
    }

    func testSearchingHidesTheUploadTileAndAnUploadsGroupWithoutAMatch() {
        let mine = pack("personal", "personal", room: nil, items: [item("a", "Mine")])
        let layout = CosmeticCatalog.layout(kind: .decoration, query: "ring", uploads: mine, added: [], more: [],
                                            builtin: [item("ring", "Ring")])
        XCTAssertFalse(layout.showsUploads)
        XCTAssertFalse(layout.showsUploadTile)
        XCTAssertEqual(layout.builtin.map(\.shortcode), ["ring"])
        let matching = CosmeticCatalog.layout(kind: .decoration, query: "mine", uploads: mine, added: [], more: [], builtin: [])
        XCTAssertTrue(matching.showsUploads)
        XCTAssertFalse(matching.showsUploadTile)
    }

    func testNothingMatchingLeavesTheLayoutEmpty() {
        let layout = CosmeticCatalog.layout(kind: .decoration, query: "zzz", uploads: nil,
                                            added: [pack("a", "A", items: [item("a", "A")])], more: [],
                                            builtin: [item("ring", "Ring")])
        XCTAssertTrue(layout.isEmpty)
    }

    func testAGroupShowsItsFirstTwentyFourUntilAskedForAll() {
        let items = (0..<60).map { item("i\($0)", "Item \($0)") }
        XCTAssertEqual(CosmeticCatalog.visible(items, showAll: false).count, 24)
        XCTAssertEqual(CosmeticCatalog.visible(items, showAll: false).first?.shortcode, "i0")
        XCTAssertEqual(CosmeticCatalog.visible(items, showAll: true).count, 60)
        XCTAssertEqual(CosmeticCatalog.visible(Array(items.prefix(5)), showAll: false).count, 5)
    }

    // MARK: Packs

    func testPacksSplitIntoAddedAndTheRest() {
        let one = pack("one", "One", room: "!a:s", items: [item("a", "A")])
        let two = pack("two", "Two", room: "!b:s", items: [item("b", "B")])
        let subscribed: Set<CosmeticPackRef> = [CosmeticPackRef(roomId: "!b:s", stateKey: "two")]
        let split = CosmeticCatalog.split([one, two], subscribed: subscribed)
        XCTAssertEqual(split.added.map(\.stateKey), ["two"])
        XCTAssertEqual(split.more.map(\.stateKey), ["one"])
    }

    func testASubscriptionNeedsTheSameRoomAndStateKey() {
        let one = pack("one", "One", room: "!a:s", items: [])
        XCTAssertFalse(CosmeticCatalog.isAdded(one, in: [CosmeticPackRef(roomId: "!a:s", stateKey: "other")]))
        XCTAssertFalse(CosmeticCatalog.isAdded(one, in: [CosmeticPackRef(roomId: "!b:s", stateKey: "one")]))
        XCTAssertTrue(CosmeticCatalog.isAdded(one, in: [CosmeticPackRef(roomId: "!a:s", stateKey: "one")]))
        XCTAssertFalse(CosmeticCatalog.isAdded(pack("personal", "p", room: nil, items: []), in: []))
    }

    func testMergedPacksAreUniqueByRoomAndKeyAndSortedByName() {
        let zed = pack("z", "Zed", room: "!a:s", items: [item("a", "A")])
        let apple = pack("a", "apple", room: "!a:s", items: [item("b", "B")])
        let again = pack("z", "Zed later", room: "!a:s", items: [item("c", "C")])
        let elsewhere = pack("z", "Zed", room: "!b:s", items: [])
        let merged = CosmeticCatalog.merged([[zed, apple], [again, elsewhere]])
        XCTAssertEqual(merged.map(\.displayName), ["apple", "Zed", "Zed"])
        XCTAssertEqual(merged.last(where: { $0.roomId == "!a:s" })?.items.map(\.shortcode), ["a"])
    }

    // MARK: Built-in set

    func testBuiltInItemsCarryTheirIdAsUrlAndNoPalette() {
        let plates = CosmeticCatalog.builtinItems(.nameplate)
        XCTAssertEqual(plates.map(\.url), CosmeticPacks.nameplateIds)
        XCTAssertTrue(plates.allSatisfy { $0.kind == .nameplate && $0.palette == nil && $0.pieces.isEmpty })
        XCTAssertEqual(CosmeticCatalog.builtinItems(.decoration).map(\.url), CosmeticPacks.decorationIds)
        XCTAssertEqual(CosmeticCatalog.builtinItems(.profileFrame).map(\.url), CosmeticPacks.frameIds)
        XCTAssertTrue(CosmeticCatalog.builtinItems(.effect).allSatisfy { CosmeticPacks.effectIds.contains($0.url) })
    }

    func testWearingABuiltInStoresJustItsId() {
        let plate = CosmeticCatalog.builtinItems(.nameplate)[0]
        XCTAssertEqual(CosmeticPacks.profileValue(of: plate), .string(plate.url))
    }

    // MARK: Worn

    func testTheWornAddressIsThatOfTheKindAskedFor() {
        var profile = ExtendedProfile()
        XCTAssertNil(CosmeticCatalog.wornURL(of: profile, kind: .decoration))
        profile.profileFrame = .id("vines")
        profile.avatarDecoration = .id("mxc://s/ring")
        profile.nameplate = .nameplate(url: "mxc://s/plate", palette: nil)
        profile.profileEffect = .frame(url: "", pieces: [])
        XCTAssertEqual(CosmeticCatalog.wornURL(of: profile, kind: .decoration), "mxc://s/ring")
        XCTAssertEqual(CosmeticCatalog.wornURL(of: profile, kind: .nameplate), "mxc://s/plate")
        XCTAssertEqual(CosmeticCatalog.wornURL(of: profile, kind: .profileFrame), "vines")
        XCTAssertNil(CosmeticCatalog.wornURL(of: profile, kind: .effect))
    }

    func testAWornNameIsFoundInTheBuiltInSetAndInPacksOfThatKind() {
        let builtin = [item("ring", "Ring")]
        let room = pack("p", "P", items: [item("rain", "Blue Rain"), item("plate", "Plate", kind: .nameplate)])
        XCTAssertEqual(CosmeticCatalog.name(of: "mxc://s/ring", kind: .decoration, builtin: [
            CosmeticPackItem(shortcode: "ring", name: "Ring", url: "mxc://s/ring", kind: .decoration, palette: nil, pieces: []),
        ], packs: []), "Ring")
        XCTAssertEqual(CosmeticCatalog.name(of: "mxc://s/rain", kind: .decoration, builtin: builtin, packs: [room]), "Blue Rain")
        XCTAssertNil(CosmeticCatalog.name(of: "mxc://s/rain", kind: .nameplate, builtin: builtin, packs: [room]))
        XCTAssertNil(CosmeticCatalog.name(of: "mxc://s/gone", kind: .decoration, builtin: builtin, packs: [room]))
    }

    func testDraftsAreShownOnTopOfTheSavedProfile() {
        var saved = ExtendedProfile()
        saved.avatarDecoration = .id("ring")
        saved.profileEffect = .id("snow")
        let shown = saved.applying([.decoration: CosmeticDraft(value: nil), .nameplate: CosmeticDraft(value: .id("sunset"))])
        XCTAssertNil(shown.avatarDecoration)
        XCTAssertEqual(shown.profileEffect, .id("snow"))
        XCTAssertEqual(shown.nameplate, .id("sunset"))
        XCTAssertEqual(saved.avatarDecoration, .id("ring"))
    }

    func testWearingChangesOnlyThatKind() {
        var profile = ExtendedProfile()
        profile.nameplate = .id("sunset")
        let next = profile.wearing(.id("halo"), as: .decoration)
        XCTAssertEqual(next.worn(.decoration), .id("halo"))
        XCTAssertEqual(next.worn(.nameplate), .id("sunset"))
        XCTAssertNil(next.worn(.profileFrame))
    }

    func testEachKindIsStoredInItsOwnProfileFields() {
        XCTAssertEqual(ProfileFields.keys(for: .decoration), ProfileFields.decorationKeys)
        XCTAssertEqual(ProfileFields.keys(for: .effect), ProfileFields.effectKeys)
        XCTAssertEqual(ProfileFields.keys(for: .nameplate), ProfileFields.nameplateKeys)
        XCTAssertEqual(ProfileFields.keys(for: .profileFrame), ProfileFields.frameKeys)
    }

    func testAStoredValueIsReadByItsKind() {
        XCTAssertEqual(CosmeticPacks.parse(.decoration, .string("mxc://s/a")), .id("mxc://s/a"))
        XCTAssertNil(CosmeticPacks.parse(.decoration, .string("not-a-decoration")))
        XCTAssertNil(CosmeticPacks.parse(.nameplate, nil))
    }

    // MARK: Last pick wins

    func testOnlyTheLastPickOfAKindIsTheLast() {
        var turns = CosmeticWearTurns()
        let first = turns.next(.decoration)
        let second = turns.next(.decoration)
        XCTAssertFalse(turns.isLast(.decoration, first))
        XCTAssertTrue(turns.isLast(.decoration, second))
    }

    func testKindsCountTheirPicksApart() {
        var turns = CosmeticWearTurns()
        let decoration = turns.next(.decoration)
        let nameplate = turns.next(.nameplate)
        XCTAssertTrue(turns.isLast(.decoration, decoration))
        XCTAssertTrue(turns.isLast(.nameplate, nameplate))
        _ = turns.next(.nameplate)
        XCTAssertTrue(turns.isLast(.decoration, decoration))
        XCTAssertFalse(turns.isLast(.nameplate, nameplate))
    }
}
