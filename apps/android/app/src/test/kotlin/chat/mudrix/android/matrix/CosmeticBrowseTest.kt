package chat.mudrix.android.matrix

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CosmeticBrowseTest {
    private fun item(kind: CosmeticKind, code: String, name: String = code) =
        CosmeticPacks.Item(code, name, "mxc://example.org/$code", kind)

    private fun pack(room: String, key: String, name: String, vararg items: CosmeticPacks.Item) =
        CosmeticPacks.Pack(room, key, name, null, items.toList())

    private val deco = CosmeticKind.decoration

    private fun view(
        uploads: List<CosmeticPacks.Item> = emptyList(),
        added: List<CosmeticPacks.Pack> = emptyList(),
        more: List<CosmeticPacks.Pack> = emptyList(),
        builtin: List<CosmeticPacks.Item> = emptyList(),
        query: String = "",
        kind: CosmeticKind = deco,
    ) = CosmeticBrowse.view(kind, uploads, added, more, builtin, query)

    private fun many(kind: CosmeticKind, count: Int, prefix: String = "b") =
        (1..count).map { CosmeticBrowse.builtinItem(kind, "$prefix$it", "$prefix $it") }

    @Test
    fun aTabHoldsOnlyItsOwnKind() {
        val result = view(
            uploads = listOf(item(deco, "mine"), item(CosmeticKind.effect, "fx")),
            added = listOf(pack("!a", "p", "Rings", item(deco, "r1"), item(CosmeticKind.nameplate, "n1"))),
            more = listOf(pack("!b", "q", "Plates", item(CosmeticKind.nameplate, "n2"))),
        )
        assertEquals(listOf("mine"), result.own.map { it.shortcode })
        assertEquals(listOf("r1"), result.added.single().items.map { it.shortcode })
        assertTrue(result.more.isEmpty())
        assertEquals(2, result.total)
    }

    @Test
    fun emptyGroupsAreLeftOut() {
        val result = view(added = listOf(pack("!a", "p", "Plates", item(CosmeticKind.nameplate, "n1"))))
        assertTrue(result.added.isEmpty())
        assertTrue(result.nothing)
    }

    @Test
    fun theSearchFieldAppearsAboveTwelveItems() {
        assertFalse(view(builtin = many(deco, 12)).canSearch)
        assertTrue(view(builtin = many(deco, 13)).canSearch)
        assertEquals(13, view(uploads = many(deco, 3), builtin = many(deco, 10)).total)
        assertEquals(15, view(builtin = many(deco, 10), more = listOf(pack("!a", "p", "P", *many(deco, 5).toTypedArray()))).total)
    }

    @Test
    fun aSearchKeepsMatchingNamesAndIsCaseBlind() {
        val result = view(builtin = many(deco, 20), query = "  B 7 ")
        assertEquals(listOf("b7"), result.builtin.map { it.shortcode })
        assertTrue(result.searching)
        val ten = view(builtin = many(deco, 20), query = "b 1")
        assertEquals(listOf("b1", "b10", "b11", "b12", "b13", "b14", "b15", "b16", "b17", "b18", "b19"), ten.builtin.map { it.shortcode })
    }

    @Test
    fun aPackWhoseNameMatchesKeepsAllItsItems() {
        val rings = pack("!a", "p", "Garden rings", item(deco, "x1", "alpha"), item(deco, "x2", "beta"))
        val other = pack("!b", "q", "Other", item(deco, "y1", "alpha two"), item(deco, "y2", "gamma"))
        val result = view(builtin = many(deco, 12), added = listOf(rings), more = listOf(other), query = "garden")
        assertEquals(listOf("x1", "x2"), result.added.single().items.map { it.shortcode })
        assertTrue(result.more.isEmpty())
        assertTrue(result.builtin.isEmpty())
        val byItem = view(builtin = many(deco, 12), added = listOf(rings), more = listOf(other), query = "alpha")
        assertEquals(listOf("x1"), byItem.added.single().items.map { it.shortcode })
        assertEquals(listOf("y1"), byItem.more.single().items.map { it.shortcode })
    }

    @Test
    fun aSearchWithNoUploadMatchHidesTheUploadGroup() {
        val result = view(uploads = listOf(item(deco, "mine", "Gold ring")), builtin = many(deco, 14), query = "b 3")
        assertFalse(result.showUploads)
        assertTrue(result.own.isEmpty())
        assertTrue(view(uploads = listOf(item(deco, "mine", "Gold ring")), builtin = many(deco, 14), query = "gold").showUploads)
        assertTrue(view(uploads = listOf(item(deco, "mine")), builtin = many(deco, 14)).showUploads)
    }

    @Test
    fun theUploadGroupStaysEvenWithNothingUploaded() {
        val result = view(builtin = many(deco, 3))
        assertTrue(result.showUploads)
        assertTrue(result.own.isEmpty())
    }

    @Test
    fun aSearchIsIgnoredWhileTheFieldIsHidden() {
        val result = view(builtin = many(deco, 5), query = "nothing like it")
        assertEquals(5, result.builtin.size)
        assertFalse(result.searching)
        assertFalse(result.nothing)
    }

    @Test
    fun noMatchAtAllIsNothing() {
        val result = view(builtin = many(deco, 20), query = "zzz")
        assertTrue(result.searching)
        assertTrue(result.nothing)
    }

    @Test
    fun aGroupStartsWithTwentyFourItems() {
        val items = many(deco, 30)
        assertEquals(24, CosmeticBrowse.shown(items, all = false).size)
        assertEquals(30, CosmeticBrowse.shown(items, all = true).size)
        assertEquals(items.take(24), CosmeticBrowse.shown(items, all = false))
        assertEquals(5, CosmeticBrowse.shown(items.take(5), all = false).size)
    }

    @Test
    fun packsAreMergedOnceAndSortedByName() {
        val a = pack("!a", "p", "banana", item(deco, "1"))
        val b = pack("!b", "q", "Apple", item(deco, "2"))
        val aAgain = pack("!a", "p", "banana", item(deco, "1"), item(deco, "3"))
        val merged = CosmeticBrowse.mergePacks(listOf(a, b), listOf(aAgain))
        assertEquals(listOf("Apple", "banana"), merged.map { it.displayName })
        assertEquals(2, merged.last().items.size)
    }

    @Test
    fun packsSplitIntoAddedAndTheRest() {
        val a = pack("!a", "p", "A", item(deco, "1"))
        val b = pack("!b", "q", "B", item(deco, "2"))
        val subscriptions = mapOf<String, Map<String, JsonElement>>("!a" to mapOf("p" to JsonObject(emptyMap())))
        val (added, more) = CosmeticBrowse.partition(listOf(a, b), subscriptions)
        assertEquals(listOf("A"), added.map { it.displayName })
        assertEquals(listOf("B"), more.map { it.displayName })
        val (none, all) = CosmeticBrowse.partition(listOf(a, b), emptyMap())
        assertTrue(none.isEmpty())
        assertEquals(2, all.size)
    }

    @Test
    fun addingAndRemovingOnePackChangesOnlyThatPack() {
        val start = mapOf<String, Map<String, JsonElement>>(
            "!a" to mapOf("p" to JsonObject(emptyMap()), "r" to JsonObject(emptyMap())),
            "!b" to mapOf("q" to JsonObject(emptyMap())),
        )
        val added = CosmeticPacks.withSubscription(start, "!c", "s", true)
        assertEquals(start.keys + "!c", added.keys)
        assertEquals(start["!a"], added["!a"])
        val removed = CosmeticPacks.withSubscription(added, "!a", "p", false)
        assertEquals(setOf("r"), removed["!a"]!!.keys)
        assertEquals(start["!b"], removed["!b"])
        assertEquals(start, CosmeticPacks.withSubscription(added, "!c", "s", false))
    }

    @Test
    fun aWornValueIsNamedByBuiltInThenPacksThenTheFallback() {
        val builtin = listOf(CosmeticBrowse.builtinItem(deco, "ring", "Ring"))
        val packItems = listOf(item(deco, "x", "From pack"), CosmeticPacks.Item("ring", "Not it", "ring", CosmeticKind.effect))
        assertEquals("Ring", CosmeticBrowse.nameOf(deco, "ring", builtin, packItems, "Decorations"))
        assertEquals("From pack", CosmeticBrowse.nameOf(deco, "mxc://example.org/x", builtin, packItems, "Decorations"))
        assertEquals("Decorations", CosmeticBrowse.nameOf(deco, "mxc://example.org/gone", builtin, packItems, "Decorations"))
        assertEquals("Not it", CosmeticBrowse.nameOf(CosmeticKind.effect, "ring", builtin, packItems, "Effects"))
    }

    @Test
    fun wearingABuiltInStoresItsIdAndAPackItemItsMedia() {
        val builtin = CosmeticBrowse.builtinItem(deco, "ring", "Ring")
        assertEquals(CosmeticPacks.Value.Id("ring"), CosmeticPacks.parseValue(CosmeticPacks.valueOf(builtin)))
        assertEquals(JsonPrimitive("ring"), CosmeticPacks.valueOf(builtin))
        val pack = item(deco, "x")
        assertEquals(CosmeticPacks.Value.Media(pack.url), CosmeticPacks.parseValue(CosmeticPacks.valueOf(pack)))
    }

    @Test
    fun draftsShowAheadOfWhatIsSaved() {
        val saved = ExtendedProfile(
            avatarDecoration = CosmeticPacks.Value.Id("ring"),
            nameplate = CosmeticPacks.Value.Media("mxc://example.org/plate"),
        )
        val drafts = mapOf(
            deco to WornDraft(CosmeticPacks.Value.Media("mxc://example.org/new")),
            CosmeticKind.nameplate to WornDraft(null),
            CosmeticKind.effect to WornDraft(CosmeticPacks.Value.Id("snow")),
        )
        val shown = WornCosmetics.withDrafts(saved, drafts)
        assertEquals("mxc://example.org/new", WornCosmetics.wornKey(shown, deco))
        assertNull(WornCosmetics.wornKey(shown, CosmeticKind.nameplate))
        assertEquals("snow", WornCosmetics.wornKey(shown, CosmeticKind.effect))
        assertNull(WornCosmetics.wornKey(shown, CosmeticKind.profile_frame))
        assertEquals("ring", WornCosmetics.wornKey(saved, deco))
        assertEquals(saved, WornCosmetics.withDrafts(saved, emptyMap()))
    }

    @Test
    fun eachKindHasItsProfileFields() {
        assertEquals(ProfileFields.DECORATION_KEYS, WornCosmetics.keysOf(deco))
        assertEquals(ProfileFields.EFFECT_KEYS, WornCosmetics.keysOf(CosmeticKind.effect))
        assertEquals(ProfileFields.NAMEPLATE_KEYS, WornCosmetics.keysOf(CosmeticKind.nameplate))
        assertEquals(ProfileFields.FRAME_KEYS, WornCosmetics.keysOf(CosmeticKind.profile_frame))
        assertNull(WornCosmetics.keyOf(CosmeticPacks.Value.Media("")))
    }

    @Test
    fun ofSeveralQuickTapsOfOneKindOnlyTheLastIsSent() = runBlocking {
        val saves = LastWins<CosmeticKind>()
        val sent = mutableListOf<String>()
        val turns = listOf("a", "b", "c").map { it to saves.begin(deco) }
        val results = turns.map { (value, turn) -> async { saves.run(deco, turn) { sent += value } } }.awaitAll()
        assertEquals(listOf("c"), sent)
        assertTrue(results[0] is LastWins.Outcome.Skipped)
        assertTrue(results[1] is LastWins.Outcome.Skipped)
        assertTrue(results[2] is LastWins.Outcome.Saved)
        assertTrue(saves.isLast(deco, turns[2].second))
        assertFalse(saves.isLast(deco, turns[0].second))
    }

    @Test
    fun differentKindsDoNotSkipEachOther() = runBlocking {
        val saves = LastWins<CosmeticKind>()
        val sent = mutableListOf<String>()
        val t1 = saves.begin(deco)
        val t2 = saves.begin(CosmeticKind.effect)
        saves.run(deco, t1) { sent += "deco" }
        saves.run(CosmeticKind.effect, t2) { sent += "effect" }
        assertEquals(listOf("deco", "effect"), sent)
    }

    @Test
    fun savesRunOneAfterTheOther() = runBlocking {
        val saves = LastWins<CosmeticKind>()
        val gate = CompletableDeferred<Unit>()
        val log = mutableListOf<String>()
        val t1 = saves.begin(deco)
        val t2 = saves.begin(CosmeticKind.effect)
        val first = launch(start = CoroutineStart.UNDISPATCHED) {
            saves.run(deco, t1) {
                log += "first starts"
                gate.await()
                log += "first ends"
            }
        }
        val second = launch(start = CoroutineStart.UNDISPATCHED) { saves.run(CosmeticKind.effect, t2) { log += "second" } }
        assertEquals(listOf("first starts"), log)
        gate.complete(Unit)
        joinAll(first, second)
        assertEquals(listOf("first starts", "first ends", "second"), log)
    }

    @Test
    fun aFailedSaveIsReportedAndTheNextOneStillRuns() = runBlocking {
        val saves = LastWins<CosmeticKind>()
        val t1 = saves.begin(deco)
        val failed = saves.run(deco, t1) { throw IllegalStateException("server said no") }
        assertEquals("server said no", (failed as LastWins.Outcome.Failed).error.message)
        val t2 = saves.begin(deco)
        assertTrue(saves.run(deco, t2) { } is LastWins.Outcome.Saved)
    }

    @Test
    fun aStillWithNothingToSeeIsBlank() {
        assertTrue(CosmeticStills.isBlank(IntArray(576)))
        assertTrue(CosmeticStills.isBlank(IntArray(576) { 0x0aff0000 }))
        assertTrue(CosmeticStills.isBlank(IntArray(576) { 0x00ffffff }))
        val oneVisible = IntArray(576).also { it[300] = 0x80ff0000.toInt() }
        assertFalse(CosmeticStills.isBlank(oneVisible))
        assertFalse(CosmeticStills.isBlank(IntArray(576) { 0xff000000.toInt() }))
        assertTrue(CosmeticStills.isBlank(IntArray(0)))
    }
}
