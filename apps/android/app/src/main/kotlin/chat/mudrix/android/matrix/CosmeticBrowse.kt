package chat.mudrix.android.matrix

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement

/** What Settings > Cosmetics shows and how it changes, apart from the drawing (`Cosmetics.tsx` and `builtins.ts` on the web) */
object CosmeticBrowse {
    /** A group shows this many items until it is asked for the rest */
    const val FIRST_ITEMS = 24

    /** The search field appears once a kind has more items than this */
    const val SEARCH_FROM = 12

    data class PackGroup(val pack: CosmeticPacks.Pack, val items: List<CosmeticPacks.Item>) {
        val key: String get() = packKey(pack)
    }

    /** One tab: the person's uploads, the packs they added, the built-in ones and the other packs of their rooms */
    data class View(
        val own: List<CosmeticPacks.Item>,
        /** The uploads group is drawn: always, except while a search finds none of them */
        val showUploads: Boolean,
        val added: List<PackGroup>,
        val builtin: List<CosmeticPacks.Item>,
        val more: List<PackGroup>,
        val total: Int,
        val searching: Boolean,
    ) {
        val canSearch: Boolean get() = total > SEARCH_FROM
        val nothing: Boolean get() = own.isEmpty() && added.isEmpty() && builtin.isEmpty() && more.isEmpty()
    }

    fun packKey(pack: CosmeticPacks.Pack): String = "${pack.roomId}|${pack.stateKey}"

    /** A built-in cosmetic as a pack item: its `url` is its id */
    fun builtinItem(kind: CosmeticKind, id: String, name: String) = CosmeticPacks.Item(id, name, id, kind)

    /**
     * The tab for [kind]. A search keeps the items whose name matches, or every item of a pack whose name matches.
     * The search only counts while the kind is big enough to show the search field.
     */
    fun view(
        kind: CosmeticKind,
        uploads: List<CosmeticPacks.Item>,
        added: List<CosmeticPacks.Pack>,
        more: List<CosmeticPacks.Pack>,
        builtin: List<CosmeticPacks.Item>,
        query: String,
    ): View {
        val own = uploads.filter { it.kind == kind }
        val total = own.size + builtin.size + (added + more).sumOf { CosmeticPacks.itemsOfKind(it, kind).size }
        val needle = if (total > SEARCH_FROM) query.trim().lowercase() else ""
        fun matching(items: List<CosmeticPacks.Item>, packName: String = ""): List<CosmeticPacks.Item> =
            if (needle.isEmpty() || packName.lowercase().contains(needle)) items else items.filter { it.name.lowercase().contains(needle) }
        fun groups(packs: List<CosmeticPacks.Pack>) = packs
            .map { PackGroup(it, matching(CosmeticPacks.itemsOfKind(it, kind), it.displayName)) }
            .filter { it.items.isNotEmpty() }
        val shownOwn = matching(own)
        return View(
            own = shownOwn,
            showUploads = needle.isEmpty() || shownOwn.isNotEmpty(),
            added = groups(added),
            builtin = matching(builtin),
            more = groups(more),
            total = total,
            searching = needle.isNotEmpty(),
        )
    }

    /** The packs of the account's rooms and of its subscriptions, once each, by name */
    fun mergePacks(vararg lists: List<CosmeticPacks.Pack>): List<CosmeticPacks.Pack> {
        val byKey = LinkedHashMap<String, CosmeticPacks.Pack>()
        for (list in lists) for (pack in list) byKey[packKey(pack)] = pack
        return byKey.values.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.displayName })
    }

    /** The packs the account added, and the rest */
    fun partition(
        packs: List<CosmeticPacks.Pack>,
        subscriptions: Map<String, Map<String, JsonElement>>,
    ): Pair<List<CosmeticPacks.Pack>, List<CosmeticPacks.Pack>> =
        packs.partition { it.roomId != null && CosmeticPacks.isSubscribed(subscriptions, it.roomId, it.stateKey) }

    fun shown(items: List<CosmeticPacks.Item>, all: Boolean): List<CosmeticPacks.Item> = if (all) items else items.take(FIRST_ITEMS)

    /** The name a worn value goes by: built-in, then uploads and packs; [fallback] when nothing knows it */
    fun nameOf(
        kind: CosmeticKind,
        url: String,
        builtin: List<CosmeticPacks.Item>,
        packItems: List<CosmeticPacks.Item>,
        fallback: String,
    ): String =
        builtin.firstOrNull { it.kind == kind && it.url == url }?.name
            ?: packItems.firstOrNull { it.kind == kind && it.url == url }?.name
            ?: fallback
}

/** What is worn, shown ahead of what is saved: a change that is on its way to the server */
data class WornDraft(val value: CosmeticPacks.Value?)

/** Reading and changing the four worn cosmetics of an [ExtendedProfile] by kind */
object WornCosmetics {
    /** The profile field a kind is stored under, written under both of its key names */
    fun keysOf(kind: CosmeticKind): List<String> = when (kind) {
        CosmeticKind.decoration -> ProfileFields.DECORATION_KEYS
        CosmeticKind.effect -> ProfileFields.EFFECT_KEYS
        CosmeticKind.nameplate -> ProfileFields.NAMEPLATE_KEYS
        CosmeticKind.profile_frame -> ProfileFields.FRAME_KEYS
    }

    fun valueOf(profile: ExtendedProfile, kind: CosmeticKind): CosmeticPacks.Value? = when (kind) {
        CosmeticKind.decoration -> profile.avatarDecoration
        CosmeticKind.effect -> profile.profileEffect
        CosmeticKind.nameplate -> profile.nameplate
        CosmeticKind.profile_frame -> profile.profileFrame
    }

    fun withValue(profile: ExtendedProfile, kind: CosmeticKind, value: CosmeticPacks.Value?): ExtendedProfile = when (kind) {
        CosmeticKind.decoration -> profile.copy(avatarDecoration = value)
        CosmeticKind.effect -> profile.copy(profileEffect = value)
        CosmeticKind.nameplate -> profile.copy(nameplate = value)
        CosmeticKind.profile_frame -> profile.copy(profileFrame = value)
    }

    /** The key a worn value is compared with: the id of shipped art, or a pack item's media URL */
    fun keyOf(value: CosmeticPacks.Value?): String? = when (value) {
        is CosmeticPacks.Value.Id -> value.id
        is CosmeticPacks.Value.Media -> value.url.takeIf { it.isNotEmpty() }
        null -> null
    }

    fun wornKey(profile: ExtendedProfile, kind: CosmeticKind): String? = keyOf(valueOf(profile, kind))

    /** [saved] with every change still on its way applied */
    fun withDrafts(saved: ExtendedProfile, drafts: Map<CosmeticKind, WornDraft>): ExtendedProfile =
        drafts.entries.fold(saved) { profile, (kind, draft) -> withValue(profile, kind, draft.value) }
}

/**
 * Saves that run one after another. Of several saves of one kind that follow quickly only the last is sent: take a
 * [begin] turn when the change is made, then [run] it; a turn that is no longer the last is skipped.
 */
class LastWins<K> {
    sealed interface Outcome {
        object Saved : Outcome

        object Skipped : Outcome

        class Failed(val error: Throwable) : Outcome
    }

    private val turns = HashMap<K, Int>()
    private val lock = Mutex()

    fun begin(key: K): Int {
        val turn = (turns[key] ?: 0) + 1
        turns[key] = turn
        return turn
    }

    fun isLast(key: K, turn: Int): Boolean = turns[key] == turn

    suspend fun run(key: K, turn: Int, send: suspend () -> Unit): Outcome = lock.withLock {
        if (!isLast(key, turn)) return@withLock Outcome.Skipped
        try {
            send()
            Outcome.Saved
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            Outcome.Failed(error)
        }
    }
}

/** Stills of cosmetics. Many animations start on an empty first frame, which says nothing about them. */
object CosmeticStills {
    /** Alpha below this counts as nothing seen */
    const val SEEN = 16

    /** Whether nothing can be seen in a picture's ARGB [pixels] */
    fun isBlank(pixels: IntArray): Boolean = pixels.all { (it ushr 24) < SEEN }
}
