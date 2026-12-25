package chat.mudrix.android.matrix

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test

class SettingsSyncTest {
    private fun obj(builder: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) = buildJsonObject(builder)

    @Test
    fun namespacedNames() {
        assertEquals("io.github.kapsikkum.mudrix.home_order", Namespace.mudrixKey("home_order"))
        assertEquals("org.wizardchat.watch", Namespace.upstreamKey("watch"))
    }

    @Test
    fun stableIgnoresKeyOrder() {
        val a = obj { put("a", 1); put("b", obj { put("x", true); put("y", "z") }) }
        val b = obj { put("b", obj { put("y", "z"); put("x", true) }); put("a", 1) }
        assertEquals(SettingsSync.stable(a), SettingsSync.stable(b))
    }

    @Test
    fun onlyChangedSettingsAreApplied() {
        val before = obj { put("theme", "Nord"); put("language", "de"); put("preferences", obj { put("a", true); put("b", true) }) }
        val after = obj { put("theme", "Nord"); put("language", "fr"); put("preferences", obj { put("a", true); put("b", false) }) }
        assertEquals(obj { put("language", "fr"); put("preferences", obj { put("b", false) }) }, SettingsSync.changed(before, after))
    }

    @Test
    fun equalSettingsHaveNoChanges() {
        val settings = obj { put("theme", "Nord"); put("preferences", obj { put("a", true) }) }
        assertEquals(JsonObject(emptyMap()), SettingsSync.changed(settings, settings))
    }

    @Test
    fun changesPutIntoTheSettingsLeaveNothingToSave() {
        val before = obj { put("theme", "Nord"); put("preferences", obj { put("a", true); put("b", 1) }) }
        val after = obj { put("theme", "Rose"); put("preferences", obj { put("a", false) }) }
        val merged = SettingsSync.withChanges(before, SettingsSync.changed(before, after))
        assertEquals(obj { put("theme", "Rose"); put("preferences", obj { put("a", false); put("b", 1) }) }, merged)
        assertEquals(JsonObject(emptyMap()), SettingsSync.changed(merged, after))
    }
}
