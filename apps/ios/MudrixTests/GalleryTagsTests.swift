import XCTest
import MudrixCore
@testable import Mudrix

/// Mirrors Android's `matrix/GalleryTagsTest.kt`
final class GalleryTagsTests: XCTestCase {
    func testOnlyStillPicturesCountTowardAGallery() {
        XCTAssertTrue(GalleryTags.isGalleryImage("image/jpeg"))
        XCTAssertTrue(GalleryTags.isGalleryImage("image/gif"))
        XCTAssertFalse(GalleryTags.isGalleryImage("image/svg+xml"))
        XCTAssertFalse(GalleryTags.isGalleryImage("video/mp4"))
        XCTAssertFalse(GalleryTags.isGalleryImage(nil))
    }

    func testImagesSentTogetherShareOneIdAndAreNumberedInOrder() {
        let tags = GalleryTags.plan(mimeTypes: ["image/jpeg", "video/mp4", "image/png", "image/gif"], id: "g1")
        XCTAssertEqual(tags[0], GalleryTags.Tag(id: "g1", index: 0, count: 3))
        XCTAssertNil(tags[1])
        XCTAssertEqual(tags[2], GalleryTags.Tag(id: "g1", index: 1, count: 3))
        XCTAssertEqual(tags[3], GalleryTags.Tag(id: "g1", index: 2, count: 3))
    }

    func testASingleImageOrASetOfOnlyOtherFilesIsNotTagged() {
        XCTAssertTrue(GalleryTags.plan(mimeTypes: ["image/jpeg"], id: "g1").allSatisfy { $0 == nil })
        XCTAssertTrue(GalleryTags.plan(mimeTypes: ["video/mp4", "video/mp4"], id: "g1").allSatisfy { $0 == nil })
    }

    func testAnIdThatIsEmptyOrTooLongIsNotUsed() {
        XCTAssertTrue(GalleryTags.plan(mimeTypes: ["image/jpeg", "image/png"], id: "").allSatisfy { $0 == nil })
        XCTAssertTrue(GalleryTags.plan(mimeTypes: ["image/jpeg", "image/png"],
                                        id: String(repeating: "x", count: 65)).allSatisfy { $0 == nil })
    }

    func testTheTagGoesUnderTheCurrentMudrixKeyWithIdIndexAndCount() throws {
        let content = GalleryTags.content(GalleryTags.Tag(id: "g1", index: 1, count: 2))
        XCTAssertEqual(GalleryTags.key, "io.github.kapsikkum.mudrix.gallery")
        let tag = try XCTUnwrap(content[GalleryTags.key])
        XCTAssertEqual(tag["id"]?.string, "g1")
        XCTAssertEqual(tag["index"]?.number, 1)
        XCTAssertEqual(tag["count"]?.number, 2)
    }

    func testPicturesAndVideosShareAGalleryMessageAndOtherFilesAreLeftOut() {
        XCTAssertEqual(GalleryTags.batches(mimeTypes: ["image/jpeg", "application/pdf", "video/mp4", "image/svg+xml"]), [[0, 2]])
        XCTAssertTrue(GalleryTags.batches(mimeTypes: ["image/jpeg", "text/plain"]).isEmpty)
    }

    func testTheFilesOfAGalleryUploadAsOneGridAndOthersAsRows() {
        let gallery = UUID()
        func upload(_ name: String, _ gallery: UUID? = nil) -> PendingUpload {
            var upload = PendingUpload(preview: nil, isVideo: false, filename: name)
            upload.gallery = gallery
            return upload
        }
        let items = UploadItem.grouping([upload("a", gallery), upload("b", gallery), upload("c"), upload("d")])
        let names = items.map { item in
            switch item {
            case .single(let upload): return [upload.filename]
            case .gallery(_, let uploads): return uploads.map(\.filename)
            }
        }
        XCTAssertEqual(names, [["a", "b"], ["c"], ["d"]])
        XCTAssertEqual(items.first?.id, gallery)
    }

    func testALongSetIsSplitAndASingleOneLeftOverIsAnOrdinaryPhoto() {
        XCTAssertEqual(GalleryTags.batches(mimeTypes: Array(repeating: "image/png", count: 12)).map(\.count), [10, 2])
        XCTAssertEqual(GalleryTags.batches(mimeTypes: Array(repeating: "image/png", count: 11)).map(\.count), [10])
    }
}
