import UIKit
import XCTest
@testable import Mudrix

/// Where a profile frame's pieces go around a card, and telling an empty still from a real one
final class CardFrameTests: XCTestCase {
    private func piece(_ url: String, _ pos: String, _ layer: String?) -> CosmeticFramePiece {
        CosmeticFramePiece(url: url, pos: pos, layer: layer)
    }

    // MARK: Pieces

    func testNothingWornHasNoPieces() {
        XCTAssertTrue(CardFramePiece.pieces(of: nil).isEmpty)
        XCTAssertTrue(CardFramePiece.pieces(of: .id("no-such-built-in-frame")).isEmpty)
    }

    func testAFlatPictureIsOneCentrePieceInFront() {
        let expected = [CardFramePiece(source: .media("mxc://s/f"), pos: "center", layer: "front")]
        XCTAssertEqual(CardFramePiece.pieces(of: .id("mxc://s/f")), expected)
        XCTAssertEqual(CardFramePiece.pieces(of: .frame(url: "mxc://s/f", pieces: [])), expected)
        XCTAssertTrue(CardFramePiece.pieces(of: .frame(url: "", pieces: [])).isEmpty)
    }

    func testPiecesKeepTheirPositionAndLayerAndDefaultToTheFront() {
        let value = CosmeticValue.frame(url: "mxc://s/flat", pieces: [piece("mxc://s/a", "top", "back"), piece("mxc://s/b", "bottom", nil)])
        XCTAssertEqual(CardFramePiece.pieces(of: value), [
            CardFramePiece(source: .media("mxc://s/a"), pos: "top", layer: "back"),
            CardFramePiece(source: .media("mxc://s/b"), pos: "bottom", layer: "front"),
        ])
    }

    func testOnlyMediaPiecesHaveAnAddress() {
        XCTAssertEqual(CardFramePiece(source: .media("mxc://s/a"), pos: "top", layer: "back").mediaURL, "mxc://s/a")
        XCTAssertNil(CardFramePiece(source: .asset(name: "x", width: 1, height: 1), pos: "top", layer: "back").mediaURL)
    }

    // MARK: Layout

    private let card = CGSize(width: 300, height: 400)

    func testTheFrameReachesPastTheCardOnlyByWhatItsPicturesHoldBeyondAStandardCard() {
        XCTAssertEqual(CardFrameLayout.sideOverflow(widths: []), 0)
        XCTAssertEqual(CardFrameLayout.sideOverflow(widths: [1200, 900]), 0)
        XCTAssertEqual(CardFrameLayout.sideOverflow(widths: [1200, 1400]), 100)
    }

    func testAFrameOfCentrePiecesFillsTheCard() {
        let rect = CardFrameLayout.rect(pos: "center", natural: .zero, sideOverflow: 100, centerOnly: true, card: card)
        XCTAssertEqual(rect, CGRect(origin: .zero, size: card))
    }

    func testTheCentrePieceOfAFrameInPiecesFillsTheCardAndTheSideOverflow() {
        let rect = CardFrameLayout.rect(pos: "center", natural: .zero, sideOverflow: 100, centerOnly: false,
                                        card: CGSize(width: 600, height: 400))
        XCTAssertEqual(rect, CGRect(x: -50, y: 0, width: 700, height: 400))
    }

    func testTheTopPieceHangsAboveTheCardByWhatIsBeyondItsInside() {
        let rect = CardFrameLayout.rect(pos: "top", natural: CGSize(width: 1200, height: 600), sideOverflow: 0, centerOnly: false, card: card)
        XCTAssertEqual(rect, CGRect(x: 0, y: -47, width: 300, height: 150))
    }

    func testTheBottomPieceHangsBelowTheCard() {
        let rect = CardFrameLayout.rect(pos: "bottom", natural: CGSize(width: 1200, height: 300), sideOverflow: 0, centerOnly: false, card: card)
        XCTAssertEqual(rect, CGRect(x: 0, y: 347, width: 300, height: 75))
    }

    func testAPieceWithoutAKnownPictureSizeTakesNoRoom() {
        XCTAssertEqual(CardFrameLayout.rect(pos: "top", natural: .zero, sideOverflow: 0, centerOnly: false, card: card), .zero)
        XCTAssertEqual(CardFrameLayout.rect(pos: "center", natural: .zero, sideOverflow: 0, centerOnly: true, card: .zero), .zero)
    }

    // MARK: Empty pictures

    private func image(_ draw: (CGContext) -> Void) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64), format: format).image { draw($0.cgContext) }
    }

    func testAPictureWithNothingInItIsEmpty() {
        XCTAssertTrue(image { _ in }.isFullyTransparent)
    }

    func testAPictureWithSomethingInItIsNot() {
        let filled = image { context in
            context.setFillColor(UIColor.red.cgColor)
            context.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
        XCTAssertFalse(filled.isFullyTransparent)
        let corner = image { context in
            context.setFillColor(UIColor.blue.cgColor)
            context.fill(CGRect(x: 40, y: 40, width: 24, height: 24))
        }
        XCTAssertFalse(corner.isFullyTransparent)
    }
}
