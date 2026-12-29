import Foundation

/// Uploading your own decorations, effects, nameplates and profile frames into your personal pack
/// (`im.ponies.user_emotes`), as the web's `personalPack.ts`
enum CosmeticUpload {
    /// The largest picture taken for a custom cosmetic of this kind
    static func maxMegabytes(of kind: CosmeticKind) -> Int {
        switch kind {
        case .decoration, .nameplate: return 10
        case .effect, .profileFrame: return 15
        }
    }

    static func maxBytes(of kind: CosmeticKind) -> Int { maxMegabytes(of: kind) * 1024 * 1024 }

    enum Problem: Equatable { case unsupported, tooLarge }

    /// What a pack image's `usage` says it is, per kind
    static func usage(of kind: CosmeticKind) -> String {
        switch kind {
        case .decoration: return "profile_decoration"
        case .effect: return "profile_effect"
        case .nameplate: return "nameplate"
        case .profileFrame: return "profile_frame"
        }
    }

    /// The name a shortcode falls back to when the file name gives none
    static func fallbackName(of kind: CosmeticKind) -> String {
        switch kind {
        case .decoration: return "decoration"
        case .effect: return "effect"
        case .nameplate: return "nameplate"
        case .profileFrame: return "frame"
        }
    }

    /// PNG, APNG, GIF and WebP, from the first bytes of the picture; nil for anything else
    static func mimetype(of data: Data) -> String? {
        let head = [UInt8](data.prefix(12))
        if head.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "image/png" }
        if head.starts(with: Array("GIF87a".utf8)) || head.starts(with: Array("GIF89a".utf8)) { return "image/gif" }
        if head.count == 12, head.starts(with: Array("RIFF".utf8)), Array(head[8...]) == Array("WEBP".utf8) {
            return "image/webp"
        }
        return nil
    }

    static func check(mimetype: String?, size: Int, kind: CosmeticKind) -> Problem? {
        if mimetype == nil { return .unsupported }
        return size > maxBytes(of: kind) ? .tooLarge : nil
    }

    /// Whether `value`, what the profile holds, is the upload at `url`
    static func isWearing(_ value: CosmeticValue?, url: String) -> Bool {
        value?.url == url
    }

    /// The images of a stored pack: none when it has none; a malformed list throws, so it is never replaced
    private static func storedImages(of content: [String: Any]) throws -> [String: Any]? {
        guard let raw = content["images"], !(raw is NSNull) else { return nil }
        guard let images = raw as? [String: Any] else { throw AccountDataUnreadable() }
        return images
    }

    /// The pack with one more image, and the shortcode it got. `pack` is the stored content, or nil when there is
    /// no personal pack yet; everything else in it is kept as it is. With `numbered`, a name that is taken gets a number.
    static func adding(to pack: [String: Any]?, kind: CosmeticKind, fileName: String, numbered: Bool = false, url: String,
                       mimetype: String) throws -> (content: [String: Any], shortcode: String, name: String) {
        var content = pack ?? [:]
        if content["pack"] as? [String: Any] == nil {
            content["pack"] = ["display_name": "personal", "usage": ["emoticon", "sticker"]] as [String: Any]
        }
        var images = try storedImages(of: content) ?? [:]
        let base = PackUpload.shortcode(fromFile: fileName, fallback: fallbackName(of: kind))
        var shortcode = base
        var counter = 1
        while images[shortcode] != nil {
            shortcode = "\(base)_\(counter)"
            counter += 1
        }
        var name = fileName
        if let dot = name.lastIndex(of: "."), dot != name.startIndex { name = String(name[..<dot]) }
        if numbered {
            let taken = Set(images.values.compactMap { ($0 as? [String: Any])?["body"] as? String })
            let plain = name
            var number = 2
            while taken.contains(name) {
                name = "\(plain) \(number)"
                number += 1
            }
        }
        images[shortcode] = ["url": url, "usage": [usage(of: kind)], "body": name, "mimetype": mimetype] as [String: Any]
        content["images"] = images
        return (content, shortcode, name)
    }

    /// The pack with the image `shortcode` called `name`; only its `body` changes. Nil when there is nothing to write.
    static func renaming(shortcode: String, to name: String, in pack: [String: Any]?) throws -> [String: Any]? {
        let body = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, var content = pack, var images = try storedImages(of: content),
              var image = images[shortcode] as? [String: Any], image["body"] as? String != body else { return nil }
        image["body"] = body
        images[shortcode] = image
        content["images"] = images
        return content
    }

    /// The pack without the image `shortcode`; nil when there is no pack or no such image
    static func removing(shortcode: String, from pack: [String: Any]?) throws -> [String: Any]? {
        guard var content = pack, var images = try storedImages(of: content), images[shortcode] != nil else { return nil }
        images.removeValue(forKey: shortcode)
        content["images"] = images
        return content
    }

    // MARK: Emoji and stickers in the same pack

    /// What a pack image is used for: its own `usage`, else the pack's, else emoji and stickers (as `parsePack` reads it)
    private static func effectiveUsage(of image: [String: Any], in content: [String: Any]) -> [String] {
        func list(_ value: Any?) -> [String] { (value as? [Any])?.compactMap { $0 as? String } ?? [] }
        let packUsage = list((content["pack"] as? [String: Any])?["usage"])
        let own = list(image["usage"])
        if !own.isEmpty { return own }
        return packUsage.isEmpty ? CosmeticPacks.defaultUsage : packUsage
    }

    private static func isCosmetic(_ image: [String: Any], in content: [String: Any]) -> Bool {
        CosmeticPacks.kind(of: effectiveUsage(of: image, in: content)) != nil
    }

    /// The emoji and stickers of the personal pack, by shortcode; the cosmetics in it are left out
    static func emojiImages(of pack: [String: Any]?) -> [(shortcode: String, url: String)] {
        guard let content = pack, let images = content["images"] as? [String: Any] else { return [] }
        return images.compactMap { shortcode, raw -> (shortcode: String, url: String)? in
            guard let image = raw as? [String: Any], let url = image["url"] as? String,
                  !isCosmetic(image, in: content) else { return nil }
            return (shortcode, url)
        }.sorted { $0.shortcode < $1.shortcode }
    }

    /// The pack with one more emoji. A shortcode that a cosmetic holds is never taken over: the emoji gets the next
    /// free one (`name_1`, ...). An emoji with the same shortcode is replaced, as before.
    static func addingEmoji(to pack: [String: Any]?, shortcode: String, url: String,
                            mimetype: String) throws -> (content: [String: Any], shortcode: String) {
        var content = pack ?? [:]
        var images = try storedImages(of: content) ?? [:]
        var code = shortcode
        var counter = 1
        while let existing = images[code], (existing as? [String: Any]).map({ isCosmetic($0, in: content) }) ?? true {
            code = "\(shortcode)_\(counter)"
            counter += 1
        }
        var entry: [String: Any] = ["url": url, "body": shortcode, "info": ["mimetype": mimetype] as [String: Any]]
        if content["pack"] == nil { content["pack"] = ["usage": CosmeticPacks.defaultUsage] as [String: Any] }
        if CosmeticPacks.kind(of: effectiveUsage(of: entry, in: content)) != nil { entry["usage"] = CosmeticPacks.defaultUsage }
        images[code] = entry
        content["images"] = images
        return (content, code)
    }

    /// The pack without the emoji `shortcode`; nil when there is none, and a cosmetic is never removed this way
    static func removingEmoji(shortcode: String, from pack: [String: Any]?) throws -> [String: Any]? {
        guard let content = pack, let images = try storedImages(of: content),
              let image = images[shortcode] as? [String: Any], !isCosmetic(image, in: content) else { return nil }
        return try removing(shortcode: shortcode, from: content)
    }
}
