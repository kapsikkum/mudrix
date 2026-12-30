package chat.mudrix.android.matrix

import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileFieldsTest {
    private fun json(text: String) = Json.parseToJsonElement(text) as JsonObject

    @Test
    fun readsTheStableAndUnstableNames() {
        val profile = ProfileFields.parse(
            json(
                """{"gay.fomx.biography":{"m.text":[{"body":"hi\r\n\r\n\r\nthere"}]},
                   "m.pronouns":[{"language":"en","summary":"she/her"},"they/them","she/her"],
                   "m.tz":"Europe/Berlin","io.github.kapsikkum.mudrix.accent":"#ABC",
                   "chat.mudrix.is_user":true}""",
            ),
        )
        assertEquals("hi\n\nthere", profile.bio)
        assertEquals(listOf("she/her", "they/them"), profile.pronouns)
        assertEquals("Europe/Berlin", profile.timezone)
        assertEquals("#aabbcc", profile.accent)
        assertTrue(profile.isMudrixUser)
    }

    @Test
    fun dropsWhatItCannotTrust() {
        val profile = ProfileFields.parse(
            json("""{"m.tz":"Not/AZone","io.github.kapsikkum.mudrix.avatar_decoration":"https://evil.example/x.svg","io.github.kapsikkum.mudrix.accent":"red"}"""),
        )
        assertNull(profile.timezone)
        assertNull(profile.avatarDecoration)
        assertNull(profile.accent)
        assertFalse(profile.isMudrixUser)
    }

    @Test
    fun readsPackCosmeticsInEveryStoredShape() {
        val profile = ProfileFields.parse(
            json(
                """{"io.github.kapsikkum.mudrix.avatar_decoration":"mxc://example.org/deco",
                   "io.github.kapsikkum.mudrix.profile_effect":"mxc://example.org/fx",
                   "chat.mudrix.nameplate":{"url":"mxc://example.org/plate","palette":"berry"},
                   "io.github.kapsikkum.mudrix.profile_frame":{"url":"","pieces":[{"pos":"top","url":"mxc://example.org/top","layer":"back"}]}}""",
            ),
        )
        assertEquals(CosmeticPacks.Value.Media("mxc://example.org/deco"), profile.avatarDecoration)
        assertEquals(CosmeticPacks.Value.Media("mxc://example.org/fx"), profile.profileEffect)
        assertEquals(CosmeticPacks.Value.Media("mxc://example.org/plate", "berry"), profile.nameplate)
        assertEquals(
            CosmeticPacks.Value.Media("", pieces = listOf(CosmeticPacks.FramePiece("top", "mxc://example.org/top", "back"))),
            profile.profileFrame,
        )
    }

    @Test
    fun htmlBioIsOnlyAFallback() {
        val value = json("""{"m.biography":{"m.text":[{"body":"<b>x</b><br>y","mimetype":"text/html"},{"body":"plain"}]}}""")
        assertEquals("plain", ProfileFields.parse(value).bio)
        val htmlOnly = json("""{"m.biography":{"m.text":[{"body":"<b>x</b><br>y","mimetype":"text/html"}]}}""")
        assertEquals("x\ny", ProfileFields.parse(htmlOnly).bio)
    }

    @Test
    fun activitiesNeedAnExpiry() {
        val value = json(
            """{"io.github.kapsikkum.mudrix.activity":[{"type":"playing","name":"Game","expires":2000,"started":1000},
               {"type":"listening","name":"No expiry"},{"type":"flying","name":"x","expires":5}]}""",
        )
        val activities = ProfileFields.parse(value).activities
        assertEquals(1, activities.size)
        assertEquals(1000L, activities[0].startedAt)
        assertEquals(emptyList<ProfileActivity>(), ProfileFields.live(activities, now = 2000))
        assertEquals(1, ProfileFields.live(activities, now = 1999).size)
    }

    @Test
    fun pronounInputIsSplitAndCapped() {
        assertEquals(listOf("a", "b", "c", "d", "e"), ProfileFields.parsePronounInput("a, b; c\nd, e, f"))
    }

    @Test
    fun localTimeOffsetIsRelativeToTheViewer() {
        val now = Instant.parse("2026-01-15T12:00:00Z")
        val (time, offset) = ProfileFields.localTime("Asia/Tokyo", now, ZoneId.of("UTC"))!!
        assertEquals("21:00", time.toString())
        assertEquals(9.0, offset, 0.0)
    }

    @Test
    fun softwareAndNotes() {
        assertEquals("Synapse", ProfileFields.describeSoftware(" synapse ").label)
        assertEquals("X", ProfileFields.describeSoftware("xyz").glyph)
        assertEquals("example.org", ProfileFields.serverNameOf("@a:example.org"))
        val notes = ProfileFields.parseNotes(json("""{"notes":{"@a:b":"hello","@c:d":""}}"""))
        assertEquals(mapOf("@a:b" to "hello"), notes)
        assertEquals(notes, ProfileFields.parseNotes(ProfileFields.notesValue(notes)))
    }

    @Test
    fun readsTheStatusModeFromEitherKeyName() {
        val profile = ProfileFields.parse(
            json("""{"io.github.kapsikkum.mudrix.status":{"emoji":"🎧","text":"  a   b ","mode":"dnd","expires":4102444800000}}"""),
        )
        assertEquals(ProfileStatus("🎧", "a b", "dnd", 4102444800000), profile.status)
        assertEquals("idle", ProfileFields.parse(json("""{"chat.mudrix.status":{"mode":"idle"}}""")).status?.mode)
        assertNull(ProfileFields.parse(json("""{"io.github.kapsikkum.mudrix.status":{"mode":"away","text":" "}}""")).status)
    }

    @Test
    fun showsTheSharedStatusWhenMudrixHasNoTextOfItsOwn() {
        val shared = """"org.matrix.msc4426.status":{"emoji":"🍜","text":"Lunch"}"""
        assertEquals(ProfileStatus("🍜", "Lunch"), ProfileFields.parse(json("{$shared}")).status)
        assertEquals(
            ProfileStatus("🍜", "Lunch", "dnd"),
            ProfileFields.parse(json("""{$shared,"io.github.kapsikkum.mudrix.status":{"mode":"dnd"}}""")).status,
        )
        assertEquals(
            ProfileStatus(text = "Own"),
            ProfileFields.parse(json("""{$shared,"io.github.kapsikkum.mudrix.status":{"text":"Own"}}""")).status,
        )
        assertEquals(
            ProfileStatus("🍜", "Lunch"),
            ProfileFields.parse(json("""{$shared,"io.github.kapsikkum.mudrix.status":{"text":"Old","expires":1}}""")).status,
        )
    }

    @Test
    fun readsBothExpiryKeysAndHidesAnExpiredStatus() {
        assertEquals(99L, ProfileFields.parseStatus(json("""{"text":"a","expires":99}"""))?.expiresAt)
        assertEquals(99L, ProfileFields.parseStatus(json("""{"text":"a","expires_at":99}"""))?.expiresAt)
        assertNull(ProfileFields.parse(json("""{"io.github.kapsikkum.mudrix.status":{"text":"a","expires":1}}""")).status)
        assertNull(ProfileFields.parse(json("""{"io.github.kapsikkum.mudrix.status":{"text":"a","expires_at":1}}""")).status)
        assertNull(ProfileFields.parse(json("""{"org.wizardchat.status":{"text":"a","expires_at":1}}""")).status)
    }

    @Test
    fun theFirstLiveStatusWinsInOneOrder() {
        val own = """"io.github.kapsikkum.mudrix.status":{"text":"own"}"""
        val older = """"chat.mudrix.status":{"text":"older"}"""
        val shared = """"org.matrix.msc4426.status":{"text":"shared"}"""
        val upstream = """"org.wizardchat.status":{"text":"upstream"}"""
        fun text(vararg fields: String) = ProfileFields.parse(json("{" + fields.joinToString(",") + "}")).status?.text
        assertEquals("own", text(upstream, shared, older, own))
        assertEquals("older", text(upstream, shared, older))
        assertEquals("shared", text(upstream, shared))
        assertEquals("upstream", text(upstream))
        val expiredOwn = """"io.github.kapsikkum.mudrix.status":{"text":"own","expires":1}"""
        // Beside the current name, the older one is only a copy that may be out of date
        assertEquals("shared", text(expiredOwn, older, shared))
        assertNull(text(expiredOwn, older))
        // A Mudrix field with only a mode has no text, so the next one shows, with that mode
        val dnd = """"io.github.kapsikkum.mudrix.status":{"mode":"dnd"}"""
        assertEquals(ProfileStatus(text = "shared", mode = "dnd"), ProfileFields.parse(json("{$dnd,$older,$shared}")).status)
        assertEquals(ProfileStatus(text = "upstream", mode = "dnd"), ProfileFields.parse(json("{$dnd,$upstream}")).status)
        // The mode of the upstream field is not read
        assertNull(ProfileFields.parse(json("""{"org.wizardchat.status":{"text":"x","mode":"idle"}}""")).status?.mode)
    }

    @Test
    fun anOwnStatusWithOnlyAnEmojiCounts() {
        val emojiOnly = """"io.github.kapsikkum.mudrix.status":{"emoji":"🍜"}"""
        val shared = """"org.matrix.msc4426.status":{"text":"shared"}"""
        assertEquals(ProfileStatus(emoji = "🍜"), ProfileFields.parse(json("{$emojiOnly,$shared}")).status)
    }

    @Test
    fun readsTheSharedStatusFormat() {
        assertEquals(ProfileStatus("🍜"), ProfileFields.parseSharedStatus(json("""{"emoji":"🍜","text":"🍜"}""")))
        assertEquals(
            ProfileStatus(text = "Lunch", expiresAt = 99),
            ProfileFields.parseSharedStatus(
                json("""{"emoji":"💬","text":"Lunch","org.wizardchat.no_emoji":true,"org.wizardchat.expires_at":99}"""),
            ),
        )
        assertNull(ProfileFields.parseSharedStatus(json("""{"text":" "}""")))
        assertNull(
            ProfileFields.parse(json("""{"org.matrix.msc4426.status":{"text":"Lunch","org.wizardchat.expires_at":1}}""")).status,
        )
    }

    @Test
    fun writesAStatusBackInTheWebShape() {
        val status = ProfileStatus("🎧", "Listening", "dnd", 99)
        val value = ProfileFields.statusValue(status) as JsonObject
        assertEquals("🎧", value["emoji"]?.jsonPrimitive?.content)
        assertEquals("Listening", value["text"]?.jsonPrimitive?.content)
        assertEquals("dnd", value["mode"]?.jsonPrimitive?.content)
        assertEquals(99L, value["expires"]?.jsonPrimitive?.longOrNull)
        assertNull(ProfileFields.statusValue(null))
        assertEquals(status, ProfileFields.parseStatus(value))
    }

    @Test
    fun statusesExpireAndDotPresenceFollowsTheWebRule() {
        assertTrue(ProfileFields.isStatusExpired(ProfileStatus(expiresAt = 5), now = 5))
        assertNull(ProfileFields.activeStatus(ProfileStatus(mode = "dnd", expiresAt = 5), now = 10))
        assertEquals("dnd", ProfileFields.activeStatus(ProfileStatus(mode = "dnd"), now = 10)?.mode)

        assertEquals(DotPresence.offline, ProfileFields.effectiveDotPresence("offline", "dnd"))
        assertEquals(DotPresence.dnd, ProfileFields.effectiveDotPresence("online", "dnd"))
        assertEquals(DotPresence.dnd, ProfileFields.effectiveDotPresence(null, "dnd"))
        assertEquals(DotPresence.unavailable, ProfileFields.effectiveDotPresence("online", "idle"))
        assertEquals(DotPresence.online, ProfileFields.effectiveDotPresence("online", null))
        assertNull(ProfileFields.effectiveDotPresence(null, null))
    }

    @Test
    fun theActivityTabDistinguishesLoadingEmptyUnavailableAndShown() {
        assertEquals(ProfileFields.ActivityState.loading, ProfileFields.activityState(loaded = false, failed = false, liveCount = 0))
        assertEquals(ProfileFields.ActivityState.loading, ProfileFields.activityState(loaded = false, failed = false, liveCount = 2))
        assertEquals(ProfileFields.ActivityState.unavailable, ProfileFields.activityState(loaded = false, failed = true, liveCount = 0))
        assertEquals(ProfileFields.ActivityState.unavailable, ProfileFields.activityState(loaded = true, failed = true, liveCount = 0))
        assertEquals(ProfileFields.ActivityState.empty, ProfileFields.activityState(loaded = true, failed = false, liveCount = 0))
        assertEquals(ProfileFields.ActivityState.shown, ProfileFields.activityState(loaded = true, failed = false, liveCount = 1))
    }
}
