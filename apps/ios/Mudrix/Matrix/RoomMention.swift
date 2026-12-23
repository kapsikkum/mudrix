import Foundation

/// Whole-room mentions: @room, @everyone and @all, as a word of their own
enum RoomMention {
    nonisolated(unsafe) static let pattern = #/(?:^|[\s(])(@(?:room|everyone|all))(?=[\s).,!?;:]|$)/#.ignoresCase()

    static func isIn(_ text: String) -> Bool {
        text.contains(pattern)
    }
}
