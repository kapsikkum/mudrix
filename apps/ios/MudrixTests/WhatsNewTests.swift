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
}
