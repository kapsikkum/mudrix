import XCTest
import MudrixCore
@testable import Mudrix

final class ProfileFieldsTests: XCTestCase {
    private func json(_ text: String) -> JSONValue {
        (try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))) ?? .null
    }

    func testReadsTheStableAndUnstableNames() {
        let profile = ProfileFields.parse(json("""
            {"gay.fomx.biography":{"m.text":[{"body":"hi\\r\\n\\r\\n\\r\\nthere"}]},
             "m.pronouns":[{"language":"en","summary":"she/her"},"they/them","she/her"],
             "m.tz":"Europe/Berlin","io.github.kapsikkum.mudrix.accent":"#ABC",
             "chat.mudrix.is_user":true}
            """))
        XCTAssertEqual(profile.bio, "hi\n\nthere")
        XCTAssertEqual(profile.pronouns, ["she/her", "they/them"])
        XCTAssertEqual(profile.timezone, "Europe/Berlin")
        XCTAssertEqual(profile.accent, "#aabbcc")
        XCTAssertTrue(profile.isMudrixUser)
    }

    func testDropsWhatItCannotTrust() {
        let profile = ProfileFields.parse(json("""
            {"m.tz":"Not/AZone","io.github.kapsikkum.mudrix.avatar_decoration":"https://evil.example/x.svg",
             "io.github.kapsikkum.mudrix.accent":"red"}
            """))
        XCTAssertNil(profile.timezone)
        XCTAssertNil(profile.avatarDecoration)
        XCTAssertNil(profile.accent)
        XCTAssertFalse(profile.isMudrixUser)
    }

    func testTheSharedStatusShowsWhenMudrixHasNone() {
        let shared = #""org.matrix.msc4426.status":{"emoji":"🍜","text":"Lunch"}"#
        func line(_ text: String) -> String? { ProfileFields.liveStatus(ProfileFields.parse(json(text))) }
        XCTAssertEqual(line("{\(shared)}"), "🍜 Lunch")
        XCTAssertEqual(line("{\(shared),\"io.github.kapsikkum.mudrix.status\":{\"text\":\"Own\"}}"), "Own")
        XCTAssertEqual(line("{\(shared),\"io.github.kapsikkum.mudrix.status\":{\"mode\":\"dnd\"}}"), "🍜 Lunch")
        XCTAssertEqual(line(#"{"org.matrix.msc4426.status":{"emoji":"🍜","text":"🍜"}}"#), "🍜")
        XCTAssertEqual(line(#"{"org.matrix.msc4426.status":{"emoji":"💬","text":"Lunch","org.wizardchat.no_emoji":true}}"#), "Lunch")
        XCTAssertNil(line(#"{"org.matrix.msc4426.status":{"text":"Lunch","org.wizardchat.expires_at":1}}"#))
    }

    func testTheFirstLiveStatusWinsInOneOrder() {
        func line(_ fields: String...) -> String? {
            ProfileFields.liveStatus(ProfileFields.parse(json("{" + fields.joined(separator: ",") + "}")))
        }
        let own = #""io.github.kapsikkum.mudrix.status":{"text":"own"}"#
        let older = #""chat.mudrix.status":{"text":"older"}"#
        let shared = #""org.matrix.msc4426.status":{"text":"shared"}"#
        let upstream = #""org.wizardchat.status":{"text":"upstream"}"#
        XCTAssertEqual(line(upstream, shared, older, own), "own")
        XCTAssertEqual(line(upstream, shared, older), "older")
        XCTAssertEqual(line(upstream, shared), "shared")
        XCTAssertEqual(line(upstream), "upstream")
        let expiredOwn = #""io.github.kapsikkum.mudrix.status":{"text":"own","expires":1}"#
        // Beside the current name, the older one is only a copy that may be out of date
        XCTAssertEqual(line(expiredOwn, older, shared), "shared")
        XCTAssertNil(line(expiredOwn, older))
        // A Mudrix field with only a mode has no text, so the next one shows
        let dnd = #""io.github.kapsikkum.mudrix.status":{"mode":"dnd"}"#
        XCTAssertEqual(line(dnd, upstream), "upstream")
        // An own status with only an emoji is a status
        let emojiOnly = #""io.github.kapsikkum.mudrix.status":{"emoji":"🍜"}"#
        XCTAssertEqual(line(emojiOnly, shared), "🍜")
    }

    func testBothExpiryKeysAreReadAndAnExpiredStatusIsHidden() {
        func line(_ status: String) -> String? {
            ProfileFields.liveStatus(ProfileFields.parse(json(#"{"io.github.kapsikkum.mudrix.status":"# + status + "}")))
        }
        XCTAssertNil(line(#"{"text":"a","expires":1}"#))
        XCTAssertNil(line(#"{"text":"a","expires_at":1}"#))
        XCTAssertEqual(line(#"{"text":"a","expires":4102444800000}"#), "a")
        XCTAssertEqual(line(#"{"text":"a","expires_at":4102444800000}"#), "a")
        XCTAssertNil(ProfileFields.liveStatus(ProfileFields.parse(json(#"{"org.wizardchat.status":{"text":"a","expires_at":1}}"#))))
    }

    func testHtmlBioIsOnlyAFallback() {
        let both = json("""
            {"m.biography":{"m.text":[{"body":"<b>x</b><br>y","mimetype":"text/html"},{"body":"plain"}]}}
            """)
        XCTAssertEqual(ProfileFields.parse(both).bio, "plain")
        let htmlOnly = json("""
            {"m.biography":{"m.text":[{"body":"<b>x</b><br>y","mimetype":"text/html"}]}}
            """)
        XCTAssertEqual(ProfileFields.parse(htmlOnly).bio, "x\ny")
    }

    func testActivitiesNeedAnExpiry() {
        let value = json("""
            {"io.github.kapsikkum.mudrix.activity":[{"type":"playing","name":"Game","expires":2000,"started":1000},
             {"type":"listening","name":"No expiry"},{"type":"flying","name":"x","expires":5}]}
            """)
        let activities = ProfileFields.parse(value).activities
        XCTAssertEqual(activities.count, 1)
        XCTAssertEqual(activities[0].startedAt, 1000)
        XCTAssertTrue(ProfileFields.live(activities, now: Date(timeIntervalSince1970: 2)).isEmpty)
        XCTAssertEqual(ProfileFields.live(activities, now: Date(timeIntervalSince1970: 1.999)).count, 1)
    }

    func testPronounInputIsSplitAndCapped() {
        XCTAssertEqual(ProfileFields.parsePronounInput("a, b; c\nd, e, f"), ["a", "b", "c", "d", "e"])
    }

    func testLocalTimeOffsetIsRelativeToTheViewer() throws {
        let now = Date(timeIntervalSince1970: 1_768_478_400) // 2026-01-15T12:00:00Z
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let local = try XCTUnwrap(ProfileFields.localTime("Asia/Tokyo", now: now, viewer: utc))
        XCTAssertEqual(local.offsetHours, 9)
    }

    func testSoftwareAndNotes() {
        XCTAssertEqual(ProfileFields.describeSoftware(" synapse ").label, "Synapse")
        XCTAssertEqual(ProfileFields.describeSoftware("xyz").glyph, "X")
        XCTAssertEqual(ProfileFields.serverName(of: "@a:example.org"), "example.org")
        let notes = ProfileFields.parseNotes(json("""
            {"notes":{"@a:b":"hello","@c:d":""}}
            """))
        XCTAssertEqual(notes, ["@a:b": "hello"])
        XCTAssertEqual(ProfileFields.parseNotes(ProfileFields.notesValue(notes)), notes)
    }

    func testTheActivityTabDistinguishesLoadingEmptyUnavailableAndShown() {
        XCTAssertEqual(ProfileFields.activityState(loaded: false, failed: false, liveCount: 0), .loading)
        XCTAssertEqual(ProfileFields.activityState(loaded: false, failed: false, liveCount: 2), .loading)
        XCTAssertEqual(ProfileFields.activityState(loaded: false, failed: true, liveCount: 0), .unavailable)
        XCTAssertEqual(ProfileFields.activityState(loaded: true, failed: true, liveCount: 0), .unavailable)
        XCTAssertEqual(ProfileFields.activityState(loaded: true, failed: false, liveCount: 0), .empty)
        XCTAssertEqual(ProfileFields.activityState(loaded: true, failed: false, liveCount: 1), .shown)
    }
}
