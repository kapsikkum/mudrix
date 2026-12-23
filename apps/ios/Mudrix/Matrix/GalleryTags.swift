import Foundation
import MudrixCore

/// Which files of a send go together, and the gallery tag Mudrix puts on each image of a multi-image send so other clients show them as one
/// set: the web's `features/timeline/message/gallery.ts` and Android's `matrix/GalleryTags.kt`.
enum GalleryTags {
    static let key = Namespace.mudrixKey("gallery")
    private static let maxIdLength = 64
    /// More than this is sent as several galleries: the whole list has to fit in one event
    private static let maxItems = 10

    /// Shared by every image sent together
    struct Tag: Equatable {
        let id: String
        let index: Int
        let count: Int
    }

    /// A still picture (GIFs included) can be in a gallery; SVG and anything else cannot
    static func isGalleryImage(_ mimetype: String?) -> Bool {
        guard let mimetype else { return false }
        return mimetype.hasPrefix("image/") && mimetype != "image/svg+xml"
    }

    /// Whether a file can be drawn in a gallery message: a picture or a video
    static func isGalleryMedia(_ mimetype: String?) -> Bool {
        isGalleryImage(mimetype) || mimetype?.hasPrefix("video/") == true
    }

    /// The positions of the files each gallery message of a send holds; the other files are sent on their own
    static func batches(mimeTypes: [String?]) -> [[Int]] {
        let media = mimeTypes.indices.filter { isGalleryMedia(mimeTypes[$0]) }
        return stride(from: 0, to: media.count, by: maxItems)
            .map { Array(media[$0..<min($0 + maxItems, media.count)]) }
            .filter { $0.count >= 2 }
    }

    /// One tag per file, in order: the images of a send with two or more of them, nil for the rest
    static func plan(mimeTypes: [String?], id: String) -> [Tag?] {
        let images = mimeTypes.filter { isGalleryImage($0) }.count
        guard images >= 2, !id.isEmpty, id.count <= maxIdLength else {
            return Array(repeating: nil, count: mimeTypes.count)
        }
        var index = 0
        return mimeTypes.map { type -> Tag? in
            guard isGalleryImage(type) else { return nil }
            let tag = Tag(id: id, index: index, count: images)
            index += 1
            return tag
        }
    }

    /// The content key a tag is sent under, merged into the message
    static func content(_ tag: Tag) -> JSONValue {
        .object([
            key: .object([
                "id": .string(tag.id),
                "index": .number(Double(tag.index)),
                "count": .number(Double(tag.count)),
            ]),
        ])
    }
}
