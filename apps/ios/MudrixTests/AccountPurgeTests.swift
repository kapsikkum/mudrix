import XCTest
import MudrixCore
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

    func testShareOwnershipKeepsAnotherAccountsFiles() {
        XCTAssertTrue(ShareInbox.belongsToAccount(owner: "@alice:example.org", account: "@alice:example.org", onlyAccount: false))
        XCTAssertFalse(ShareInbox.belongsToAccount(owner: "@bob:example.org", account: "@alice:example.org", onlyAccount: true))
        XCTAssertFalse(ShareInbox.belongsToAccount(owner: nil, account: "@alice:example.org", onlyAccount: false))
        XCTAssertTrue(ShareInbox.belongsToAccount(owner: nil, account: "@alice:example.org", onlyAccount: true))
        // Clearing the account signing out keeps another account's entry and removes legacy ownerless ones
        XCTAssertTrue(ShareInbox.clearsOnSignOut(owner: "@alice:example.org", account: "@alice:example.org"))
        XCTAssertFalse(ShareInbox.clearsOnSignOut(owner: "@alice:example.org", account: "@bob:example.org"))
        XCTAssertTrue(ShareInbox.clearsOnSignOut(owner: nil, account: "@bob:example.org"))
    }

    func testShareItemAndRoomListRecordTheirAccount() throws {
        let stored = ShareInbox.StoredRooms(account: "@alice:example.org", rooms: [
            ShareInbox.RoomEntry(id: "!a:example.org", name: "A", isDirect: false),
        ])
        let decoded = try XCTUnwrap(ShareInbox.decodeRooms(JSONEncoder().encode(stored)))
        XCTAssertEqual(decoded.account, "@alice:example.org")
        XCTAssertEqual(decoded.rooms.map(\.id), ["!a:example.org"])

        // A room list saved before the owner was stored still decodes, with no owner
        let legacyRooms = try XCTUnwrap(ShareInbox.decodeRooms(
            Data(#"[{"id":"!a:example.org","name":"A","isDirect":false}]"#.utf8)))
        XCTAssertNil(legacyRooms.account)
        XCTAssertEqual(legacyRooms.rooms.map(\.id), ["!a:example.org"])

        let item = ShareInbox.Item(id: UUID(), roomId: "!a:example.org", roomIds: ["!a:example.org"],
                                   text: "hi", files: ["0/a.jpg"], account: "@alice:example.org")
        let partial = try XCTUnwrap(item.removingSent(roomId: "!a:example.org", sentFiles: [], textSent: true))
        XCTAssertEqual(partial.account, "@alice:example.org")
        let roundTrip = try JSONDecoder().decode(ShareInbox.Item.self, from: JSONEncoder().encode(partial))
        XCTAssertEqual(roundTrip.account, "@alice:example.org")
        XCTAssertNil(item.removingSent(roomId: "!a:example.org", sentFiles: ["0/a.jpg"], textSent: true))

        // An item queued before the owner was stored still decodes
        let legacyItem = try JSONDecoder().decode(ShareInbox.Item.self, from: Data(
            #"{"id":"6F9619FF-8B86-D011-B42D-00C04FC964FF","roomId":"!a:example.org","text":"hi","files":["0/a.jpg"]}"#.utf8))
        XCTAssertNil(legacyItem.account)
        XCTAssertTrue(ShareInbox.clearsOnSignOut(owner: legacyItem.account, account: "@alice:example.org"))
    }

    func testSharePermanentFailuresAreNotRetried() {
        XCTAssertTrue(ShareSender.isPermanentFailure(WizardError(code: "matrix", message: "x", errcode: "M_TOO_LARGE")))
        XCTAssertTrue(ShareSender.isPermanentFailure(WizardError(code: "matrix", message: "x", errcode: "M_FORBIDDEN")))
        XCTAssertTrue(ShareSender.isPermanentFailure(WizardError(code: "matrix", message: "x", errcode: "M_NOT_FOUND")))
        XCTAssertTrue(ShareSender.isPermanentFailure(WizardError(code: "unknownRoom", message: "x")))
        XCTAssertTrue(ShareSender.isPermanentFailure(CocoaError(.fileNoSuchFile)))
        XCTAssertTrue(ShareSender.isPermanentFailure(CocoaError(.fileReadCorruptFile)))
        XCTAssertTrue(ShareSender.isPermanentFailure(ImagePrep.PrepareError()))
        XCTAssertFalse(ShareSender.isPermanentFailure(WizardError(code: "matrix", message: "x", errcode: "M_LIMIT_EXCEEDED")))
        XCTAssertFalse(ShareSender.isPermanentFailure(WizardError(code: "matrix", message: "x", errcode: "M_UNKNOWN")))
        XCTAssertFalse(ShareSender.isPermanentFailure(WizardError(code: "sdk", message: "x")))
        XCTAssertFalse(ShareSender.isPermanentFailure(WizardError(code: "homeserver", message: "x")))
        XCTAssertFalse(ShareSender.isPermanentFailure(URLError(.notConnectedToInternet)))
        XCTAssertFalse(ShareSender.isPermanentFailure(CancellationError()))
        XCTAssertFalse(ShareSender.isPermanentFailure(CocoaError(.fileWriteOutOfSpace)))
        XCTAssertFalse(ShareSender.isPermanentFailure(nil))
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
