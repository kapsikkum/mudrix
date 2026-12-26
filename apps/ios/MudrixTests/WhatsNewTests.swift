import Foundation
import XCTest
@testable import Mudrix

/// The bundled What's new notes: <version>[.<lang>].md, where a preview keeps its suffix (26.12.21-next.1.md)
final class WhatsNewTests: XCTestCase {
    func testFileNamesGiveVersionAndLanguage() {
        XCTAssertEqual(WhatsNew.parseFileName("26.12.20.md")?.version, "26.12.20")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.20.md")?.language, "")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.1.de.md")?.version, "26.12.1")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.1.de.md")?.language, "de")
        // The number of a preview is part of its version, not a language
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.1.md")?.version, "26.12.21-next.1")
        XCTAssertEqual(WhatsNew.parseFileName("26.12.21-next.1.md")?.language, "")
        XCTAssertEqual(WhatsNew.parseFileName("26.11.0-next.2.de.md")?.version, "26.11.0-next.2")
        XCTAssertEqual(WhatsNew.parseFileName("26.11.0-next.2.de.md")?.language, "de")
        XCTAssertNil(WhatsNew.parseFileName("26.12.md"))
        XCTAssertNil(WhatsNew.parseFileName("README.md"))
        XCTAssertNil(WhatsNew.parseFileName("26.12.20.txt"))
    }

    func testAPreviewSortsBetweenTheReleasesAroundIt() {
        XCTAssertEqual(WhatsNew.compareVersions("26.12.20", "26.12.21-next.1"), .orderedAscending)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21-next.1", "26.12.21"), .orderedAscending)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21", "26.12.21-next.1"), .orderedDescending)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21-next.2", "26.12.21-next.10"), .orderedAscending)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21-next", "26.12.21-next.1"), .orderedAscending)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.9", "26.12.10"), .orderedAscending)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21", "26.12.21"), .orderedSame)
        XCTAssertEqual(WhatsNew.compareVersions("26.12.21-next.1", "26.12.21-next.1"), .orderedSame)
    }

    func testThePreviewNoteIsTheNewest() {
        let entry = WhatsNew.select(files: ["26.12.20.md": "Old", "26.12.21-next.1.md": "Preview"], language: "en")
        XCTAssertEqual(entry?.version, "26.12.21-next.1")
        XCTAssertEqual(entry?.markdown, "Preview")
    }

    func testTheStableNoteWinsOverItsPreview() {
        let entry = WhatsNew.select(
            files: ["26.12.20.md": "Old", "26.12.21-next.1.md": "Preview", "26.12.21.md": "Stable"], language: "en")
        XCTAssertEqual(entry?.version, "26.12.21")
        XCTAssertEqual(entry?.markdown, "Stable")
    }

    func testTheNoteComesInTheUsersLanguage() {
        let files = [
            "26.12.21-next.1.md": "---\ndate: 2026-12-25\n---\nEnglish",
            "26.12.21-next.1.de.md": "Deutsch",
        ]
        let german = WhatsNew.select(files: files, language: "de")
        XCTAssertEqual(german?.version, "26.12.21-next.1")
        XCTAssertEqual(german?.markdown, "Deutsch")
        // A translation without a date takes the one of the default note
        XCTAssertNotNil(german?.date)
        XCTAssertEqual(german?.date, WhatsNew.select(files: files, language: "en")?.date)
        // No translation: the default note
        XCTAssertEqual(WhatsNew.select(files: files, language: "fr")?.markdown, "English")
        XCTAssertEqual(WhatsNew.select(files: files, language: "")?.markdown, "English")
    }

    func testBlankAndForeignFilesAreIgnored() {
        XCTAssertNil(WhatsNew.select(files: [:], language: "en"))
        XCTAssertNil(WhatsNew.select(files: ["README.md": "Notes", "26.12.md": "Notes"], language: "en"))
        let entry = WhatsNew.select(files: ["26.12.20.md": "Old", "26.12.21.md": " \n\n"], language: "en")
        XCTAssertEqual(entry?.version, "26.12.20")
    }
}
