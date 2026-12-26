import XCTest
@testable import Mudrix

/// What's new on a preview build: the exact -next.N note, never a newer or inapplicable one
final class WhatsNewTests: XCTestCase {
    func testStableAndPreviewFileNamesParseWithTheirLanguage() {
        XCTAssertEqual(WhatsNew.parseFileName("26.12.20.md")?.version, "26.12.20")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.20.md")?.language, "")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.1.de.md")?.version, "26.12.1")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.1.de.md")?.language, "de")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.1.md")?.version, "26.12.21-next.1")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.1.md")?.language, "")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.1.de.md")?.version, "26.12.21-next.1")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.1.de.md")?.language, "de")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.10.md")?.version, "26.12.21-next.10")
    }

    func testFilesThatAreNotNotesDoNotParse() {
        XCTAssertNil(WhatsNew.parseFileName("README.md"))
        XCTAssertNil(WhatsNew.parseFileName("26.12.md"))
        XCTAssertNil(WhatsNew.parseFileName("26.12.20.txt"))
        XCTAssertNil(WhatsNew.parseFileName("26.12.20.md.bak"))
    }

    func testPreviewNumbersCompareNumericallyAndSortBeforeTheStable() {
        XCTAssertLessThan(WhatsNew.compareVersions("26.12.21-next.2", "26.12.21-next.10"), 0)
        XCTAssertGreaterThan(WhatsNew.compareVersions("26.12.21-next.10", "26.12.21-next.2"), 0)
        XCTAssertLessThan(WhatsNew.compareVersions("26.12.21-next.10", "26.12.21"), 0)
        XCTAssertLessThan(WhatsNew.compareVersions("26.12.9", "26.12.20"), 0)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21-next.1", "26.12.21-next.1"), 0)
    }

    func testAPreviewBuildShowsItsExactPreviewNoteNotANewerOne() {
        let available = ["26.12.20", "26.12.21-next.1", "26.12.21-next.10", "26.12.21"]
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "26.12.21-next.1"), "26.12.21-next.1")
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "26.12.21-next.10"), "26.12.21-next.10")
    }

    func testAPreviewBuildWithoutItsExactNoteFallsBackToTheLastStable() {
        let available = ["26.12.20", "26.12.21-next.1", "26.12.21-next.10"]
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "26.12.21-next.2"), "26.12.20")
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "26.12.21-next.3"), "26.12.20")
    }

    func testAStableBuildShowsItsStableNoteNeverAPreviewOrANewerVersion() {
        let available = ["26.12.20", "26.12.21-next.1", "26.12.22"]
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "26.12.20"), "26.12.20")
        // No stable note for this version yet: the last stable, not the preview leading up to it
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "26.12.21"), "26.12.20")
        XCTAssertNil(WhatsNew.selectVersion(from: ["26.12.21-next.1"], current: "26.12.19"))
    }

    func testAVersionlessBuildShowsTheNewestStableNeverAPreview() {
        let available = ["26.12.20", "26.12.21-next.1"]
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: "0.0.0"), "26.12.20")
        XCTAssertEqual(WhatsNew.selectVersion(from: available, current: ""), "26.12.20")
    }

    private func note(date: String?, body: String) -> String {
        (date.map { "---\ndate: \($0)\n---\n\n" } ?? "") + body
    }

    private func day(_ year: Int, _ month: Int, _ day: Int) -> Date? {
        Calendar.current.date(from: DateComponents(year: year, month: month, day: day))
    }

    func testTheExactPreviewNoteWinsInTheReadersLanguage() {
        let files = [
            (name: "26.12.20.md", text: note(date: "2026-12-20", body: "Stable twenty")),
            (name: "26.12.21-next.1.md", text: note(date: "2026-12-26", body: "Preview one")),
            (name: "26.12.21-next.1.de.md", text: note(date: "2026-12-26", body: "Vorschau eins")),
        ]
        let german = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21-next.1", language: "de")
        XCTAssertEqual(german?.version, "26.12.21-next.1")
        XCTAssertEqual(german?.markdown, "Vorschau eins")
        XCTAssertEqual(german?.date, day(2026, 12, 26))
    }

    func testALanguageWithoutANoteFallsBackToTheEnglishNoteAndItsDate() {
        let files = [
            (name: "26.12.21-next.1.md", text: note(date: "2026-12-26", body: "Preview one")),
            (name: "26.12.21-next.1.de.md", text: note(date: nil, body: "Vorschau eins")),
        ]
        let french = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21-next.1", language: "fr")
        XCTAssertEqual(french?.markdown, "Preview one")
        XCTAssertEqual(french?.date, day(2026, 12, 26))
        // A localized note without a date of its own takes the English note's date
        let german = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21-next.1", language: "de")
        XCTAssertEqual(german?.markdown, "Vorschau eins")
        XCTAssertEqual(german?.date, day(2026, 12, 26))
    }

    func testAStableBuildNeverShowsThePreviewNoteBundledBesideIt() {
        let files = [
            (name: "26.12.20.md", text: note(date: "2026-12-20", body: "Stable twenty")),
            (name: "26.12.21-next.1.md", text: note(date: "2026-12-26", body: "Preview one")),
        ]
        let entry = WhatsNew.entryFromFiles(files, currentVersion: "26.12.20", language: "en")
        XCTAssertEqual(entry?.version, "26.12.20")
        XCTAssertEqual(entry?.markdown, "Stable twenty")
    }

    func testAnExactPreviewOnlyInAnotherLanguageFallsBackToThePreviousUsableStable() {
        let files = [
            (name: "26.12.20.md", text: note(date: "2026-12-20", body: "Stable twenty")),
            (name: "26.12.21-next.1.fr.md", text: note(date: "2026-12-26", body: "Aperçu un")),
        ]
        let entry = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21-next.1", language: "de")
        XCTAssertEqual(entry?.version, "26.12.20")
        XCTAssertEqual(entry?.markdown, "Stable twenty")
    }

    func testAnEmptyLocalizedNotePrefersTheUsableEnglishNoteAtTheSameVersion() {
        let files = [
            (name: "26.12.21-next.1.md", text: note(date: "2026-12-26", body: "Preview one")),
            (name: "26.12.21-next.1.de.md", text: note(date: "2026-12-26", body: "")),
        ]
        let entry = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21-next.1", language: "de")
        XCTAssertEqual(entry?.version, "26.12.21-next.1")
        XCTAssertEqual(entry?.markdown, "Preview one")
        XCTAssertEqual(entry?.date, day(2026, 12, 26))
    }

    func testAnExactPreviewWithNoUsableBodyFallsBackToThePreviousUsableStable() {
        let files = [
            (name: "26.12.20.md", text: note(date: "2026-12-20", body: "Stable twenty")),
            (name: "26.12.21-next.1.md", text: note(date: "2026-12-26", body: "")),
            (name: "26.12.21-next.1.de.md", text: note(date: "2026-12-26", body: "")),
        ]
        let entry = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21-next.1", language: "de")
        XCTAssertEqual(entry?.version, "26.12.20")
        XCTAssertEqual(entry?.markdown, "Stable twenty")
    }

    func testAVersionWhoseBodiesAreAllEmptyIsNotSelectedOverAnOlderUsableOne() {
        let files = [
            (name: "26.12.20.md", text: note(date: "2026-12-20", body: "Stable twenty")),
            (name: "26.12.21.md", text: note(date: "2026-12-21", body: "")),
        ]
        let entry = WhatsNew.entryFromFiles(files, currentVersion: "26.12.21", language: "en")
        XCTAssertEqual(entry?.version, "26.12.20")
        XCTAssertEqual(entry?.markdown, "Stable twenty")
    }

    func testNoSeenRecordYetThenTheLegacyRecordMigratesIntoThePerVersionRecord() {
        XCTAssertFalse(WhatsNew.hasSeenRecord(legacy: nil, stored: nil))
        XCTAssertFalse(WhatsNew.hasSeenRecord(legacy: "", stored: ""))
        XCTAssertTrue(WhatsNew.hasSeenRecord(legacy: "26.12.21-next.1", stored: nil))
        XCTAssertTrue(WhatsNew.hasSeenRecord(legacy: nil, stored: "26.12.20"))
        XCTAssertEqual(WhatsNew.seenVersions(legacy: "26.12.21-next.1", stored: nil), ["26.12.21-next.1"])
        XCTAssertEqual(WhatsNew.seenVersions(legacy: "26.12.21-next.1", stored: "26.12.20"),
                       ["26.12.20", "26.12.21-next.1"])
        XCTAssertEqual(WhatsNew.seenVersions(legacy: nil, stored: nil), Set<String>())
    }

    func testMarkingAPreviewSeenKeepsTheStableItFallsBackToAlreadySeen() {
        // Read stable 26.12.20, then the 26.12.21-next.1 preview; a later next.2 build falls
        // back to the stable note, which must not be shown again
        var seen = WhatsNew.seenVersions(legacy: "26.12.20", stored: nil)
        seen = WhatsNew.seenAfterMark(seen, "26.12.21-next.1")
        XCTAssertEqual(seen, ["26.12.20", "26.12.21-next.1"])
        let fallback = WhatsNew.selectVersion(from: ["26.12.20", "26.12.21-next.1"], current: "26.12.21-next.2")
        XCTAssertEqual(fallback, "26.12.20")
        XCTAssertTrue(seen.contains(fallback ?? ""))
    }

    func testALegacySeenVersionIsPersistedIntoTheHistoryOnceNeverOnAFirstInstall() {
        XCTAssertEqual(WhatsNew.migratedSeenVersions(legacy: "26.12.20", stored: nil), "26.12.20")
        XCTAssertEqual(WhatsNew.migratedSeenVersions(legacy: "26.12.21-next.1", stored: "26.12.20"),
                       "26.12.20,26.12.21-next.1")
        // Already in the history: nothing to write again
        XCTAssertNil(WhatsNew.migratedSeenVersions(legacy: "26.12.20", stored: "26.12.20,26.12.21-next.1"))
        // No legacy version (first install, or only the history exists): write nothing
        XCTAssertNil(WhatsNew.migratedSeenVersions(legacy: nil, stored: nil))
        XCTAssertNil(WhatsNew.migratedSeenVersions(legacy: "", stored: ""))
        XCTAssertNil(WhatsNew.migratedSeenVersions(legacy: nil, stored: "26.12.20"))
    }
}
