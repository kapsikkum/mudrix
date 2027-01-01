import XCTest
@testable import Mudrix

/// `VoiceRecorder`: a recording waits after Stop, and only Send lets it go.
///
/// Every test method is annotated and the isolated reads come before the assertions, for the reasons in
/// `GifFavouritesTests`.
final class VoiceRecorderTests: XCTestCase {
    private func makeRecording(_ duration: TimeInterval = 3) throws -> VoiceRecorder.Recording {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        try Data("audio".utf8).write(to: url)
        return VoiceRecorder.Recording(url: url, duration: duration, waveform: [0.5])
    }

    private func exists(_ recording: VoiceRecorder.Recording) -> Bool {
        FileManager.default.fileExists(atPath: recording.url.path)
    }

    @MainActor
    private func check(_ recorder: VoiceRecorder, _ state: VoiceRecorder.State, _ recording: VoiceRecorder.Recording?,
                       line: UInt = #line) {
        let (currentState, currentRecording) = (recorder.state, recorder.recording)
        XCTAssertEqual(currentState, state, line: line)
        XCTAssertEqual(currentRecording, recording, line: line)
    }

    @MainActor
    func testAFinishedRecordingWaits() throws {
        let recorder = VoiceRecorder()
        let recording = try makeRecording()
        let early = recorder.startSending()
        XCTAssertNil(early)
        recorder.finish(recording)
        check(recorder, .recorded, recording)
        XCTAssertTrue(exists(recording))
        recorder.cancel()
        check(recorder, .idle, nil)
        XCTAssertFalse(exists(recording))
    }

    @MainActor
    func testATooShortRecordingIsDroppedWithANotice() throws {
        let recorder = VoiceRecorder()
        let recording = try makeRecording(0.2)
        recorder.finish(recording)
        check(recorder, .tooShort, nil)
        XCTAssertFalse(exists(recording))
        let (told, again) = (recorder.takeProblem(), recorder.takeProblem())
        XCTAssertNotNil(told)
        XCTAssertNil(again)
        check(recorder, .idle, nil)
        XCTAssertFalse(VoiceRecorder.State.tooShort.isOpen)
    }

    @MainActor
    func testSendingDeletesTheFileOnceItWent() throws {
        let recorder = VoiceRecorder()
        let recording = try makeRecording()
        recorder.finish(recording)
        let first = recorder.startSending()
        // A second tap sends nothing, and it can't be deleted on its way
        let second = recorder.startSending()
        XCTAssertEqual(first, recording)
        XCTAssertNil(second)
        recorder.cancel()
        check(recorder, .sending, recording)
        XCTAssertTrue(exists(recording))
        recorder.sendEnded(recording, sent: true)
        check(recorder, .idle, nil)
        XCTAssertFalse(exists(recording))
    }

    @MainActor
    func testAFailedSendLeavesTheRecordingToTryAgain() throws {
        let recorder = VoiceRecorder()
        let recording = try makeRecording()
        recorder.finish(recording)
        _ = recorder.startSending()
        let kept = recorder.sendEnded(recording, sent: false)
        XCTAssertTrue(kept)
        check(recorder, .recorded, recording)
        XCTAssertTrue(exists(recording))
        let again = recorder.startSending()
        XCTAssertEqual(again, recording)
        recorder.sendEnded(recording, sent: true)
    }

    @MainActor
    func testLeavingTheRoomDropsAWaitingRecordingButLetsASendFinish() throws {
        let recorder = VoiceRecorder()
        let waiting = try makeRecording()
        recorder.finish(waiting)
        recorder.dispose()
        check(recorder, .idle, nil)
        XCTAssertFalse(exists(waiting))

        let sending = try makeRecording()
        recorder.finish(sending)
        _ = recorder.startSending()
        recorder.dispose()
        check(recorder, .idle, nil)
        XCTAssertTrue(exists(sending))
        // A late send does not touch the next recording
        let next = try makeRecording()
        recorder.finish(next)
        let kept = recorder.sendEnded(sending, sent: false)
        XCTAssertFalse(kept)
        XCTAssertFalse(exists(sending))
        check(recorder, .recorded, next)
        recorder.dispose()
    }

    @MainActor
    func testStrayFilesAreCleanedUp() throws {
        let stray = try makeRecording()
        VoiceRecorder.purgeRecordings()
        XCTAssertFalse(exists(stray))
    }

    func testTheTimeCountsDownWhileItPlays() {
        XCTAssertEqual(VoiceRecorder.shownSeconds(duration: 12, progress: 0, playing: false), 12)
        XCTAssertEqual(VoiceRecorder.shownSeconds(duration: 12, progress: 0.25, playing: true), 9)
        XCTAssertEqual(VoiceRecorder.shownSeconds(duration: 12, progress: 0.25, playing: false), 12)
    }
}
