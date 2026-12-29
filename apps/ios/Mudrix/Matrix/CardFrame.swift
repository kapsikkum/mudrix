import CoreGraphics

/// One picture of a profile frame and where it sits around a card
struct CardFramePiece: Equatable {
    enum Source: Equatable {
        case media(String)
        /// A built-in frame's picture in the app, with its size in pixels
        case asset(name: String, width: Double, height: Double)
    }

    let source: Source
    let pos: String
    let layer: String

    var mediaURL: String? {
        if case .media(let url) = source { return url }
        return nil
    }

    /// The pieces a frame is drawn from: its own pieces, its one flat picture as a centre piece, or a built-in's assets
    static func pieces(of value: CosmeticValue?) -> [CardFramePiece] {
        switch value {
        case .frame(let url, let pieces)?:
            if !pieces.isEmpty {
                return pieces.map { CardFramePiece(source: .media($0.url), pos: $0.pos, layer: $0.layer ?? "front") }
            }
            return url.isEmpty ? [] : [CardFramePiece(source: .media(url), pos: "center", layer: "front")]
        case .id(let url)? where url.hasPrefix("mxc://"):
            return [CardFramePiece(source: .media(url), pos: "center", layer: "front")]
        case .id(let id)?:
            return BuiltinCosmetics.frame(id).map {
                CardFramePiece(source: .asset(name: $0.image, width: $0.width, height: $0.height), pos: $0.pos, layer: $0.layer)
            }
        default:
            return []
        }
    }
}

/// Where the pieces of a frame go around a card, the way the web lays them out: the centre piece fills the card, the
/// top and bottom pieces reach past its edges by what their pictures hold beyond a 1200 pixel wide card
enum CardFrameLayout {
    static let designWidth = 1200.0
    static let topInside = 412.0
    static let bottomInside = 212.0

    /// How far, in design pixels, the frame reaches past each side of the card
    static func sideOverflow(widths: [Double]) -> Double {
        max(0, ((widths.max() ?? 0) - designWidth) / 2).rounded()
    }

    /// The pieces' rectangle in the card's own coordinates. Top and bottom pieces need their picture's size.
    static func rect(pos: String, natural: CGSize, sideOverflow: Double, centerOnly: Bool, card: CGSize) -> CGRect {
        guard card.width > 0, card.height > 0 else { return .zero }
        if centerOnly { return CGRect(origin: .zero, size: card) }
        let scale = card.width / designWidth
        let side = sideOverflow * scale
        let width = card.width + side * 2
        if pos != "top", pos != "bottom" { return CGRect(x: -side, y: 0, width: width, height: card.height) }
        guard natural.width > 0, natural.height > 0 else { return .zero }
        let height = natural.height * width / natural.width
        if pos == "top" {
            return CGRect(x: -side, y: -max(0, natural.height - topInside) * scale, width: width, height: height)
        }
        return CGRect(x: -side, y: card.height + max(0, natural.height - bottomInside) * scale - height, width: width, height: height)
    }
}
