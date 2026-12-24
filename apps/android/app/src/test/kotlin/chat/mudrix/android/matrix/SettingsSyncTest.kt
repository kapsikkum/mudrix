package chat.mudrix.android.matrix

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsSyncTest {
    private fun obj(builder: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) = buildJsonObject(builder)

    @Test
    fun namesMatchTheWeb() {
        assertEquals("io.github.kapsikkum.mudrix.settings", SettingsSync.SETTINGS_TYPE)
        assertEquals("chat.mudrix.settings", SettingsSync.PREVIOUS_SETTINGS_TYPE)
        assertEquals("org.wizardchat.settings", SettingsSync.UPSTREAM_SETTINGS_TYPE)
        assertEquals("io.github.kapsikkum.mudrix.home_order", Namespace.mudrixKey("home_order"))
        assertEquals("org.wizardchat.watch", Namespace.upstreamKey("watch"))
    }

    @Test
    fun readsTheEarlierMudrixEventFirstThenFallsBack() {
        val previous = obj { put("language", "de") }
        val current = obj { put("language", "fr") }
        val upstream = obj { put("language", "en") }
        assertEquals(previous, SettingsSync.pick(mapOf(SettingsSync.PREVIOUS_SETTINGS_TYPE to previous, SettingsSync.SETTINGS_TYPE to current)))
        assertEquals(current, SettingsSync.pick(mapOf(SettingsSync.SETTINGS_TYPE to current, SettingsSync.UPSTREAM_SETTINGS_TYPE to upstream)))
        assertEquals(upstream, SettingsSync.pick(mapOf(SettingsSync.UPSTREAM_SETTINGS_TYPE to upstream)))
        assertNull(SettingsSync.pick(mapOf(SettingsSync.SETTINGS_TYPE to JsonPrimitive("nope"))))
    }

    @Test
    fun onlyUpstreamSettingsDoNotCountAsSaved() {
        assertFalse(SettingsSync.hasMudrixSettings(mapOf(SettingsSync.UPSTREAM_SETTINGS_TYPE to obj { put("language", "en") })))
        assertTrue(SettingsSync.hasMudrixSettings(mapOf(SettingsSync.SETTINGS_TYPE to obj {})))
    }

    @Test
    fun stableIgnoresKeyOrder() {
        val a = obj { put("a", 1); put("b", obj { put("x", true); put("y", "z") }) }
        val b = obj { put("b", obj { put("y", "z"); put("x", true) }); put("a", 1) }
        assertEquals(SettingsSync.stable(a), SettingsSync.stable(b))
    }

    @Test
    fun writesOnlyChangedKeysAndKeepsUnknownOnes() {
        val stored = obj {
            put("theme", "Nord")
            put("keybinds", obj { put("toggleMute", "Ctrl+M") })
            put("preferences", obj { put("uiZoom", 110); put("chatDensity", "default"); put("sendReadReceipts", true) })
        }
        val contents = mapOf(SettingsSync.SETTINGS_TYPE to stored)
        val current = obj {
            put("theme", "Nord")
            put("preferences", obj { put("chatDensity", "default"); put("sendReadReceipts", true) })
        }
        val next = obj {
            put("theme", "Nord")
            put("language", "ja")
            put("preferences", obj { put("chatDensity", "compact"); put("sendReadReceipts", true) })
        }
        val merged = SettingsSync.mergeForWrite(contents, SettingsSync.SETTINGS_TYPE, next, current, writeAll = false)
        assertEquals(JsonPrimitive("Nord"), merged["theme"])
        assertEquals(JsonPrimitive("ja"), merged["language"])
        assertEquals(stored["keybinds"], merged["keybinds"])
        val prefs = merged["preferences"] as JsonObject
        assertEquals(JsonPrimitive(110), prefs["uiZoom"])
        assertEquals(JsonPrimitive("compact"), prefs["chatDensity"])
        assertEquals(JsonPrimitive(true), prefs["sendReadReceipts"])
    }

    @Test
    fun firstSaveWritesEverything() {
        val next = obj { put("theme", "Carbon"); put("preferences", obj { put("showPresence", false) }) }
        val merged = SettingsSync.mergeForWrite(emptyMap(), SettingsSync.SETTINGS_TYPE, next, next, writeAll = true)
        assertEquals(next, merged)
    }

    @Test
    fun aNameNothingIsSavedUnderStartsFromTheOtherOne() {
        val stored = obj { put("theme", "Nord"); put("language", "de") }
        val contents = mapOf(SettingsSync.PREVIOUS_SETTINGS_TYPE to stored)
        val next = obj { put("theme", "Nord"); put("language", "de") }
        val merged = SettingsSync.mergeForWrite(contents, SettingsSync.SETTINGS_TYPE, next, next, writeAll = false)
        assertEquals(stored, merged)
    }

    @Test
    fun onlyChangedSettingsAreApplied() {
        val before = obj { put("theme", "Nord"); put("language", "de"); put("preferences", obj { put("a", true); put("b", true) }) }
        val after = obj { put("theme", "Nord"); put("language", "fr"); put("preferences", obj { put("a", true); put("b", false) }) }
        assertEquals(obj { put("language", "fr"); put("preferences", obj { put("b", false) }) }, SettingsSync.changed(before, after))
    }

    @Test
    fun anEarlierSaveComingBackIsOutdated() {
        val saves = OwnSaves()
        val first = obj { put("theme", "Nord") }
        val second = obj { put("theme", "Ocean") }
        saves.add("a", first)
        saves.add("a", second)
        assertFalse(saves.isOutdated("b", first))
        assertFalse(saves.isOutdated("a", obj { put("theme", "Rose") }))
        assertTrue(saves.isOutdated("a", first))
        assertFalse(saves.isOutdated("a", second))
        assertFalse(saves.isOutdated("a", first))
    }

    @Test
    fun phonesShareTheMobileEvent() {
        assertEquals("io.github.kapsikkum.mudrix.settings.mobile", SettingsSync.FORM_FACTOR_TYPE)
        assertEquals("org.wizardchat.settings.mobile", SettingsSync.UPSTREAM_FORM_FACTOR_TYPE)
        assertTrue(SettingsSync.FORM_FACTOR_TYPE in SettingsSync.READ_TYPES)
        assertNull(SettingsSync.pick(mapOf(SettingsSync.FORM_FACTOR_TYPE to obj { put("language", "de") })))
    }

    @Test
    fun theUpstreamFormFactorEventCountsOnlyUntilMudrixHasSettings() {
        val upstream = obj { put("chatDensity", "compact") }
        val own = obj { put("preferences", obj { put("chatDensity", "spacious") }) }
        val onlyUpstream = mapOf(SettingsSync.UPSTREAM_FORM_FACTOR_TYPE to upstream)
        assertEquals(upstream, SettingsSync.pickFormFactor(onlyUpstream))
        assertNull(SettingsSync.pickFormFactor(onlyUpstream + (SettingsSync.SETTINGS_TYPE to obj {})))
        assertEquals(own, SettingsSync.pickFormFactor(onlyUpstream + (SettingsSync.FORM_FACTOR_TYPE to own)))
    }

    @Test
    fun formFactorPreferencesReplaceTheAccountWideCopies() {
        val account = obj { put("theme", "Nord"); put("preferences", obj { put("chatDensity", "default"); put("groupImages", false); put("markdown", true) }) }
        val formFactor = obj { put("preferences", obj { put("chatDensity", "compact"); put("markdown", false) }) }
        val combined = SettingsSync.combineFormFactor(account, formFactor)
        assertEquals(
            obj { put("chatDensity", "compact"); put("groupImages", false); put("markdown", true) },
            combined["preferences"],
        )
        assertEquals(account, SettingsSync.combineFormFactor(account, null))
    }

    @Test
    fun theFirstSaveForAFormFactorCopiesItsSettingsAndLeavesTheAccountEventAlone() {
        val stored = obj { put("theme", "Nord"); put("preferences", obj { put("chatDensity", "compact"); put("markdown", true) }) }
        val contents = mapOf(SettingsSync.SETTINGS_TYPE to stored, SettingsSync.PREVIOUS_SETTINGS_TYPE to stored)
        val writes = SettingsSync.planWrites(contents, stored, stored)
        assertEquals(listOf(SettingsSync.FORM_FACTOR_TYPE), writes.map { it.first })
        assertEquals(obj { put("preferences", obj { put("chatDensity", "compact") }) }, writes.single().second)
    }

    @Test
    fun aFormFactorChangeOnlyWritesTheFormFactorEvent() {
        val account = obj { put("theme", "Nord"); put("preferences", obj { put("chatDensity", "compact"); put("markdown", true) }) }
        val own = obj { put("preferences", obj { put("chatDensity", "compact"); put("uiDensity", "default") }) }
        val contents = mapOf(SettingsSync.SETTINGS_TYPE to account, SettingsSync.PREVIOUS_SETTINGS_TYPE to account, SettingsSync.FORM_FACTOR_TYPE to own)
        val current = obj { put("theme", "Nord"); put("preferences", obj { put("chatDensity", "compact"); put("markdown", true); put("uiDensity", "default") }) }
        val next = obj { put("theme", "Nord"); put("preferences", obj { put("chatDensity", "spacious"); put("markdown", true); put("uiDensity", "default") }) }
        val writes = SettingsSync.planWrites(contents, next, current)
        assertEquals(listOf(SettingsSync.FORM_FACTOR_TYPE), writes.map { it.first })
        assertEquals(obj { put("chatDensity", "spacious"); put("uiDensity", "default") }, writes.single().second["preferences"])
    }
}
