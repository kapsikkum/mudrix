import XCTest
@testable import Mudrix

final class AccountPurgeTests: XCTestCase {
    func testShareOutcomeKeepsItemUnlessNothingIsOwedAnywhere() {
        // Nothing owed any more: done with, and only then reported sent
        XCTAssertEqual(ShareSender.outcome(remaining: 0, resolved: 1), .sent)
        XCTAssertEqual(ShareSender.outcome(remaining: 0, resolved: 3), .sent)
        // A room resolved but something is still owed (a failure, or an unresolved room): trimmed item stays queued
        XCTAssertEqual(ShareSender.outcome(remaining: 1, resolved: 1), .failed)
        XCTAssertEqual(ShareSender.outcome(remaining: 1, resolved: 3), .failed)
        // No room resolved yet: the item waits, quietly, for an account that may still come back
        XCTAssertEqual(ShareSender.outcome(remaining: 2, resolved: 0), .pending)
    }

    func testShareRetryOnlyResendsFailedRoomFilesAndText() {
        typealias Target = ShareInbox.Item.PendingTarget
        let item = ShareInbox.Item(id: UUID(), roomId: "!a:example.org",
                                   roomIds: ["!a:example.org", "!b:example.org"],
                                   text: "hi", files: ["0/a.jpg", "1/b.jpg"])
        // First pass: room A got everything, room B only its first file (text failed too)
        let afterA = item.removingSent(roomId: "!a:example.org", sentFiles: ["0/a.jpg", "1/b.jpg"], textSent: true)
        XCTAssertEqual(afterA?.effectiveTargets,
                       [Target(roomId: "!b:example.org", files: ["0/a.jpg", "1/b.jpg"], text: "hi")])
        let afterB = afterA?.removingSent(roomId: "!b:example.org", sentFiles: ["0/a.jpg"], textSent: false)
        // The retry is owed only room B's second file and its text: A is never resent, nor B's first file
        XCTAssertEqual(afterB?.effectiveTargets,
                       [Target(roomId: "!b:example.org", files: ["1/b.jpg"], text: "hi")])
        XCTAssertEqual(item.effectiveTargets.count, 2)
        // Once the retry lands, nothing is owed anywhere
        XCTAssertNil(afterB?.removingSent(roomId: "!b:example.org", sentFiles: ["1/b.jpg"], textSent: true))
        // The trimmed remainder survives the on-disk round trip
        let decoded = afterB.flatMap { try? JSONEncoder().encode($0) }
            .flatMap { try? JSONDecoder().decode(ShareInbox.Item.self, from: $0) }
        XCTAssertEqual(decoded?.effectiveTargets, afterB?.effectiveTargets)
        XCTAssertEqual(decoded?.id, item.id)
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
