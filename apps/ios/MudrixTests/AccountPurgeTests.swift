import XCTest
@testable import Mudrix

final class AccountPurgeTests: XCTestCase {
    func testShareOutcomeKeepsItemUnlessEveryRoomWasSentTo() {
        // No room resolved yet: the item waits, quietly, for an account that may still come back
        XCTAssertEqual(ShareSender.outcome(resolved: 0, sent: 0, failed: false), .pending)
        // Every room reached: done with, and only then reported sent
        XCTAssertEqual(ShareSender.outcome(resolved: 1, sent: 1, failed: false), .sent)
        XCTAssertEqual(ShareSender.outcome(resolved: 3, sent: 3, failed: false), .sent)
        // A failure anywhere — or a room that never got its copy — keeps the item queued
        XCTAssertEqual(ShareSender.outcome(resolved: 1, sent: 0, failed: true), .failed)
        XCTAssertEqual(ShareSender.outcome(resolved: 3, sent: 2, failed: true), .failed)
        XCTAssertEqual(ShareSender.outcome(resolved: 3, sent: 2, failed: false), .failed)
    }

    func testVoiceTempFilesAreRecognised() {
        XCTAssertTrue(VoiceRecorder.isRecordingFile("voice-0123-ABCD.m4a"))
        XCTAssertFalse(VoiceRecorder.isRecordingFile("voice-0123"))
        XCTAssertFalse(VoiceRecorder.isRecordingFile("notes.m4a"))
        XCTAssertFalse(VoiceRecorder.isRecordingFile("media-0123.m4a"))
    }

    func testAccountScopesDifferPerAccount() {
        let alice = AccountScope.folderName("@alice:example.org")
        let bob = AccountScope.folderName("@bob:example.org")
        XCTAssertNotEqual(alice, bob)
        XCTAssertEqual(alice, AccountScope.folderName("@alice:example.org"))
        XCTAssertTrue(alice.hasPrefix("user-"))
    }
}
