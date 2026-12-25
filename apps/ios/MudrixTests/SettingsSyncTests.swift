import XCTest
import MudrixCore
@testable import Mudrix

final class SettingsSyncTests: XCTestCase {
    private func object(_ fields: [String: JSONValue]) -> JSONValue { .object(fields) }

    func testStableIgnoresKeyOrder() {
        let a: JSONValue = object(["a": .number(1), "b": object(["x": .bool(true), "y": .string("q\"")])])
        let b: JSONValue = object(["b": object(["y": .string("q\""), "x": .bool(true)]), "a": .number(1)])
        XCTAssertEqual(SettingsSync.stable(a), SettingsSync.stable(b))
        XCTAssertNotEqual(SettingsSync.stable(a), SettingsSync.stable(object(["a": .number(2)])))
        XCTAssertEqual(SettingsSync.stable(.number(15)), "15")
    }

    func testNamespaceNames() {
        XCTAssertEqual(Namespace.mudrixKey("settings"), "io.github.kapsikkum.mudrix.settings")
        XCTAssertEqual(Namespace.legacyMudrixKey("settings"), "chat.mudrix.settings")
        XCTAssertEqual(Namespace.upstreamKey("settings"), "org.wizardchat.settings")
    }

    func testCustomThemesKeepWellFormedEntriesOnly() {
        let good: JSONValue = object([
            "id": .string("abc123"), "name": .string("  My   theme "),
            "colors": ThemeSpec.starter.json,
        ])
        let badId: JSONValue = object(["id": .string("A"), "name": .string("x"), "colors": ThemeSpec.starter.json])
        let badColor: JSONValue = object([
            "id": .string("def456"), "name": .string("y"),
            "colors": object(["bgPrimary": .string("red")]),
        ])
        let list = CustomThemes.sanitize(.array([good, badId, badColor, good]))
        XCTAssertEqual(list.count, 1)
        XCTAssertEqual(list[0].name, "My theme")
        XCTAssertEqual(list[0].themeName, "custom:abc123")
    }

    func testSharedThemeRoundTrip() {
        let theme = CustomTheme(id: "abc123", name: "Plum \"dark\"", colors: ThemeSpec.starter)
        let text = CustomThemes.serialize(theme)
        let parsed = CustomThemes.parseShared(text)
        XCTAssertEqual(parsed?.name, "Plum \"dark\"")
        XCTAssertEqual(parsed?.colors, ThemeSpec.starter)
        XCTAssertNil(CustomThemes.parseShared("{\"name\": \"x\"}"))
        XCTAssertNil(CustomThemes.parseShared("not json"))
    }

    func testOnlyChangedSettingsAreApplied() {
        let before: [String: JSONValue] = [
            "theme": .string("Nord"), "language": .string("de"),
            "preferences": object(["prettifyLinks": .bool(true), "showGifs": .bool(true)]),
        ]
        var after = before
        after["language"] = .string("fr")
        after["preferences"] = object(["prettifyLinks": .bool(true), "showGifs": .bool(false)])
        XCTAssertEqual(SettingsSync.changed(before: before, after: after),
                       ["language": .string("fr"), "preferences": object(["showGifs": .bool(false)])])
    }

    func testEqualSettingsHaveNoChanges() {
        let settings: [String: JSONValue] = ["theme": .string("Nord"), "preferences": object(["markdown": .bool(true)])]
        XCTAssertEqual(SettingsSync.changed(before: settings, after: settings), [:])
    }

    func testChangesPutIntoTheSettingsLeaveNothingToSave() {
        let before: [String: JSONValue] = ["theme": .string("Nord"), "preferences": object(["markdown": .bool(true), "zoom": .number(1)])]
        let after: [String: JSONValue] = ["theme": .string("Rose"), "preferences": object(["markdown": .bool(false)])]
        let merged = SettingsSync.withChanges(before, SettingsSync.changed(before: before, after: after))
        XCTAssertEqual(merged, ["theme": .string("Rose"), "preferences": object(["markdown": .bool(false), "zoom": .number(1)])])
        XCTAssertEqual(SettingsSync.changed(before: merged, after: after), [:])
    }
}
