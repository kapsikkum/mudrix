package chat.mudrix.android.ui.settings

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CosmeticBrowse
import chat.mudrix.android.matrix.CosmeticKind
import chat.mudrix.android.matrix.CosmeticPackStore
import chat.mudrix.android.matrix.CosmeticPacks
import chat.mudrix.android.matrix.CosmeticUploads
import chat.mudrix.android.matrix.ExtendedProfile
import chat.mudrix.android.matrix.LastWins
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.WornCosmetics
import chat.mudrix.android.matrix.WornDraft
import chat.mudrix.android.matrix.writeProfileField
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.WizardSearchField
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.cosmetics.BuiltinEffects
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog
import chat.mudrix.android.ui.cosmetics.ProfileCosmeticsCache
import chat.mudrix.android.ui.people.PersonRowOf
import chat.mudrix.android.ui.people.ProfileSheetCard
import chat.mudrix.android.ui.people.rememberHomeserverSoftware
import chat.mudrix.android.ui.people.TextFieldDialog
import chat.mudrix.android.ui.people.rememberImagesPicker
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

private val KINDS = CosmeticPacks.KINDS

private fun uploadedText(kind: CosmeticKind, name: String): String = L10n.format(
    when (kind) {
        CosmeticKind.decoration -> "profile.cosmetics.uploadedDecoration"
        CosmeticKind.effect -> "profile.cosmetics.uploadedEffect"
        CosmeticKind.nameplate -> "profile.cosmetics.uploadedNameplate"
        CosmeticKind.profile_frame -> "profile.cosmetics.uploadedFrame"
    },
    name,
)

/** A picked file that cannot be used; the message says why */
private class UploadRejected(message: String) : Exception(message)

/** The name and size a picked file reports, where it reports them */
private suspend fun describeFile(context: Context, uri: Uri): Pair<String?, Long?> = withContext(Dispatchers.IO) {
    var name: String? = null
    var size: Long? = null
    runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                name = cursor.getString(0)
                size = if (cursor.isNull(1)) null else cursor.getLong(1)
            }
        }
    }
    name to size
}

/**
 * Uploads a picked file as one of the person's own cosmetics. The file goes up exactly as it is, so animated art stays
 * animated, and it is named after the file.
 */
private suspend fun uploadCosmetic(session: MatrixSession, context: Context, uri: Uri, kind: CosmeticKind): CosmeticPackStore.Uploaded {
    val (name, size) = describeFile(context, uri)
    if (size != null && CosmeticUploads.tooLarge(kind, size)) {
        throw UploadRejected(L10n.format("profile.cosmetics.sizeLimit", CosmeticUploads.maxMb(kind)))
    }
    val data = readBytes(context, uri) ?: throw UploadRejected(L10n.format("common.somethingWentWrong"))
    val mimetype = when (val check = CosmeticUploads.check(kind, data)) {
        is CosmeticUploads.Check.Accepted -> check.mimetype
        is CosmeticUploads.Check.Unsupported -> throw UploadRejected(L10n.format("profile.cosmetics.unsupportedFormat"))
        is CosmeticUploads.Check.TooLarge -> throw UploadRejected(L10n.format("profile.cosmetics.sizeLimit", check.mb))
    }
    // The photo picker gives a number instead of the file's name, which says nothing in the list
    val fileName = name?.takeUnless { it.substringBeforeLast('.').all(Char::isDigit) }
    val label = L10n.format("settings.cosmetics.kind.${kind.name}")
    return CosmeticPackStore.uploadPersonal(session, kind, data, mimetype, fileName ?: label, numbered = fileName == null)
}

/** The cosmetics that come with the app, by kind */
private fun builtinItems(context: Context): Map<CosmeticKind, List<CosmeticPacks.Item>> = mapOf(
    CosmeticKind.decoration to CosmeticCatalog.decorations(context).map {
        CosmeticBrowse.builtinItem(CosmeticKind.decoration, it, decorationName(it))
    },
    CosmeticKind.effect to BuiltinEffects.DRAWN_IDS.map {
        CosmeticBrowse.builtinItem(CosmeticKind.effect, it, builtinName(CosmeticKind.effect, it))
    },
    CosmeticKind.nameplate to CosmeticCatalog.nameplates(context).map {
        CosmeticBrowse.builtinItem(CosmeticKind.nameplate, it.id, it.name)
    },
    CosmeticKind.profile_frame to CosmeticCatalog.frames(context).map {
        CosmeticBrowse.builtinItem(CosmeticKind.profile_frame, it.id, it.name)
    },
)

/** The name shipped art is shown under: a decoration's `profile.decoration.<camelCaseId>`, or the web's effect keys */
internal fun decorationName(id: String): String = builtinName(CosmeticKind.decoration, id)

private fun builtinName(kind: CosmeticKind, id: String): String {
    val prefix = if (kind == CosmeticKind.effect) "profile.effect" else "profile.decoration"
    val camel = id.split('-').mapIndexed { i, part -> if (i == 0) part else part.replaceFirstChar { it.uppercase() } }.joinToString("")
    val key = "$prefix.$camel"
    val text = L10n.format(key)
    return if (text == key || text.isEmpty()) id.replace('-', ' ').replaceFirstChar { it.uppercase() } else text
}

/** One tile of a group's grid */
private sealed interface Cell {
    val key: String

    object Upload : Cell {
        override val key = "upload"
    }

    class Entry(val item: CosmeticPacks.Item, val own: Boolean) : Cell {
        override val key = "${item.kind}/${item.shortcode}"
    }
}

/**
 * Settings > Cosmetics: everything you can wear on one page. A tap wears an item at once and is saved behind it;
 * the web's `settings/cosmetics` page is the model.
 */
@Composable
internal fun CosmeticsSettings(onBack: () -> Unit) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val me = session.userId
    val showPacks = prefs.showCosmeticPacks

    var tab by rememberSaveable { mutableStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    var expanded by remember { mutableStateOf(setOf<String>()) }
    var profile by remember { mutableStateOf(ExtendedProfile()) }
    var drafts by remember { mutableStateOf(mapOf<CosmeticKind, WornDraft>()) }
    var uploads by remember { mutableStateOf(listOf<CosmeticPacks.Item>()) }
    var uploadsUnreadable by remember { mutableStateOf(false) }
    var packs by remember { mutableStateOf(listOf<CosmeticPacks.Pack>()) }
    var subscriptions by remember { mutableStateOf(mapOf<String, Map<String, JsonElement>>()) }
    var packsLoading by remember { mutableStateOf(true) }
    var packsFailed by remember { mutableStateOf(false) }
    var uploading by remember { mutableStateOf(0) }
    var supported by remember { mutableStateOf(true) }
    var uploadKind by remember { mutableStateOf(CosmeticKind.decoration) }
    var renaming by remember { mutableStateOf<CosmeticPacks.Item?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf<CosmeticPacks.Item?>(null) }
    val saves = remember { LastWins<CosmeticKind>() }
    val builtins = remember { builtinItems(context) }

    val kind = KINDS[tab]
    val shown = WornCosmetics.withDrafts(profile, drafts)
    val packGroups = remember(packs, subscriptions) { CosmeticBrowse.partition(packs, subscriptions) }
    val view = remember(kind, uploads, packGroups, builtins, query) {
        CosmeticBrowse.view(kind, uploads, packGroups.first, packGroups.second, builtins.getValue(kind), query)
    }

    fun fail(error: Throwable) =
        CopyToast.show(L10n.format("common.saveFailed", error.text), CopyToast.Kind.error)

    suspend fun freshProfile(): ExtendedProfile {
        val client = session.client ?: throw IllegalStateException("not signed in")
        val id = me ?: throw IllegalStateException("not signed in")
        profile = ProfileFields.parse(client.profileFields(id))
        return profile
    }

    suspend fun reloadUploads() {
        if (session.client == null) return
        try {
            uploads = CosmeticPackStore.uploads(session)
            uploadsUnreadable = false
        } catch (_: Exception) {
            uploadsUnreadable = true
        }
    }

    suspend fun reloadPacks() {
        if (session.client == null) return
        packsLoading = true
        var failed = false
        val inRooms = runCatching { CosmeticPackStore.discoverable(session) }.onFailure { failed = true }.getOrDefault(emptyList())
        val added = runCatching { CosmeticPackStore.subscribed(session) }.onFailure { failed = true }.getOrDefault(emptyList())
        packs = CosmeticBrowse.mergePacks(inRooms, added)
        subscriptions = CosmeticPackStore.subscriptions(session)
        packsFailed = failed
        packsLoading = false
    }

    LaunchedEffect(session.client, me) { runCatching { freshProfile() } }
    LaunchedEffect(session.client) {
        val client = session.client ?: return@LaunchedEffect
        supported = runCatching { client.supportsExtendedProfiles() }.getOrDefault(true)
    }
    LaunchedEffect(session.client) { reloadUploads() }
    LaunchedEffect(session.client) { reloadPacks() }

    /** Shows the change now and saves it behind; resolves to whether it was saved (`null` takes off what is worn) */
    fun wear(of: CosmeticKind, item: CosmeticPacks.Item?): Deferred<Boolean> {
        if (!supported) return CompletableDeferred(false)
        val stored = item?.let { CosmeticPacks.valueOf(it) }
        val value = stored?.let { CosmeticPacks.parseValue(it) }
        drafts = drafts + (of to WornDraft(value))
        val turn = saves.begin(of)
        return scope.async {
            val outcome = saves.run(of, turn) { session.writeProfileField(WornCosmetics.keysOf(of), stored) }
            when (outcome) {
                is LastWins.Outcome.Saved -> {
                    profile = WornCosmetics.withValue(profile, of, value)
                    if (me != null) ProfileCosmeticsCache.invalidate(me)
                }
                is LastWins.Outcome.Failed -> fail(outcome.error)
                is LastWins.Outcome.Skipped -> Unit
            }
            if (saves.isLast(of, turn)) drafts = drafts - of
            outcome !is LastWins.Outcome.Failed
        }
    }

    fun press(item: CosmeticPacks.Item) {
        val worn = WornCosmetics.wornKey(WornCosmetics.withDrafts(profile, drafts), item.kind) == item.url
        wear(item.kind, if (worn) null else item)
    }

    fun upload(uris: List<Uri>) {
        val target = uploadKind
        scope.launch {
            uploading += 1
            val done = mutableListOf<CosmeticPackStore.Uploaded>()
            var problem: String? = null
            try {
                for (uri in uris) {
                    try {
                        val uploaded = uploadCosmetic(session, context, uri, target)
                        done += uploaded
                        uploads = CosmeticUploads.itemsOf(uploaded.content)
                        uploadsUnreadable = false
                    } catch (e: UploadRejected) {
                        problem = e.message.orEmpty()
                    }
                }
            } catch (e: Exception) {
                problem = L10n.format("common.saveFailed", e.text)
            } finally {
                uploading -= 1
            }
            // Only one message fits, and the ones that worked are already in the grid
            val failed = problem
            when {
                failed != null -> CopyToast.show(failed, CopyToast.Kind.error)
                done.size == 1 -> CopyToast.show(uploadedText(target, done[0].body))
                done.size > 1 -> CopyToast.show(L10n.format("settings.cosmetics.uploadsDone"))
            }
            // One file is one you want to wear; several are a collection to pick from
            if (uris.size == 1 && done.size == 1) {
                val one = done[0]
                wear(target, CosmeticPacks.Item(one.shortcode, one.body, one.url, target))
            }
        }
    }

    val pickFiles = rememberImagesPicker { uris -> upload(uris) }

    fun rename(item: CosmeticPacks.Item, body: String) {
        scope.launch {
            try {
                uploads = CosmeticUploads.itemsOf(CosmeticPackStore.renamePersonal(session, item.shortcode, body))
            } catch (e: Exception) {
                fail(e)
            }
        }
    }

    // Taken off first: when that fails nothing is deleted, so a deleted upload is never still worn
    fun delete(item: CosmeticPacks.Item) {
        scope.launch {
            try {
                val wornNow = WornCosmetics.wornKey(freshProfile(), item.kind) == item.url ||
                    WornCosmetics.wornKey(WornCosmetics.withDrafts(profile, drafts), item.kind) == item.url
                if (wornNow) {
                    if (!wear(item.kind, null).await()) return@launch
                    if (WornCosmetics.wornKey(freshProfile(), item.kind) == item.url) {
                        throw IllegalStateException(L10n.format("common.somethingWentWrong"))
                    }
                }
                uploads = CosmeticUploads.itemsOf(CosmeticPackStore.deletePersonal(session, item.shortcode))
            } catch (e: Exception) {
                fail(e)
            }
        }
    }

    fun changePack(pack: CosmeticPacks.Pack, add: Boolean) {
        val roomId = pack.roomId ?: return
        subscriptions = CosmeticPacks.withSubscription(subscriptions, roomId, pack.stateKey, add)
        scope.launch {
            try {
                CosmeticPackStore.updateSubscriptions(session) { CosmeticPacks.withSubscription(it, roomId, pack.stateKey, add) }
            } catch (e: Exception) {
                subscriptions = CosmeticPacks.withSubscription(subscriptions, roomId, pack.stateKey, !add)
                fail(e)
            }
        }
    }

    val ownName = session.displayName ?: me.orEmpty()
    val statusText = session.customStatus?.text
    val wornItems = remember(uploads, packs) { uploads + packs.flatMap { it.items } }
    val kindName = { of: CosmeticKind -> L10n.format("settings.cosmetics.kindPlural.${of.name}") }

    fun menuOf(item: CosmeticPacks.Item) = listOf(
        MenuItem(L10n.format("common.rename"), "pencil-simple") { renaming = item; renameText = item.name },
        MenuItem(L10n.format("common.delete"), "trash", destructive = true) { deleting = item },
    )

    Column(Modifier.fillMaxSize().background(theme.groupedBackground)) {
        WizardTopBar(tr("settings.cosmetics.title"), onBack = onBack, background = theme.groupedBackground)
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val gap = WZ.Space.space4
            val columns = maxOf(1, ((maxWidth - WZ.Space.space6 * 2 + gap) / (tileMinWidth(kind) + gap)).toInt())
            val wornUrl = WornCosmetics.wornKey(shown, kind)

            fun LazyListScope.group(
                id: String,
                cells: List<Cell>,
                itemCount: Int,
                header: @Composable () -> Unit,
            ) {
                val all = "$kind/$id" in expanded
                item(key = "$id/header") { header() }
                items(cells.chunked(columns), key = { row -> "$id/${row.first().key}" }) { row ->
                    Row(Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6), horizontalArrangement = Arrangement.spacedBy(gap)) {
                        for (cell in row) {
                            Box(Modifier.weight(1f)) {
                                when (cell) {
                                    is Cell.Upload -> UploadTile(kind, uploading > 0, { uploadKind = kind; pickFiles() })
                                    is Cell.Entry -> CosmeticTile(
                                        cell.item,
                                        worn = cell.item.url == wornUrl,
                                        live = cell.own || cell.item.url == wornUrl,
                                        ownName = ownName,
                                        ownAvatar = session.avatarUrl,
                                        onPress = { press(cell.item) },
                                        enabled = supported,
                                        menu = if (cell.own) menuOf(cell.item) else null,
                                    )
                                }
                            }
                        }
                        repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
                if (!all && itemCount > CosmeticBrowse.FIRST_ITEMS) {
                    item(key = "$id/all") {
                        Box(Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6)) {
                            CapsuleButton(
                                L10n.format("settings.cosmetics.showAll", itemCount),
                                null,
                                null,
                                { expanded = expanded + "$kind/$id" },
                            )
                        }
                    }
                }
            }

            fun LazyListScope.packGroup(entry: CosmeticBrowse.PackGroup, isAdded: Boolean) {
                val pack = entry.pack
                val all = "$kind/${if (isAdded) "added" else "more"}/${entry.key}" in expanded
                group(
                    "${if (isAdded) "added" else "more"}/${entry.key}",
                    CosmeticBrowse.shown(entry.items, all).map { Cell.Entry(it, own = false) },
                    entry.items.size,
                ) {
                    PackHeader(
                        pack.displayName,
                        pack.roomId?.let { session.roomList?.room(it)?.name }.orEmpty(),
                        isAdded,
                        onAdd = { changePack(pack, true) },
                        onRemove = { changePack(pack, false) },
                    )
                }
            }

            LazyColumn(
                Modifier.fillMaxSize().imePadding(),
                contentPadding = PaddingValues(top = WZ.Space.space4, bottom = LocalBottomBarInset.current + WZ.Space.space8),
                verticalArrangement = Arrangement.spacedBy(gap),
            ) {
                item(key = "note") {
                    Text(
                        tr("settings.cosmetics.note"),
                        Modifier.padding(horizontal = WZ.Space.space6),
                        style = wizardFont(WZ.FontSize.sm),
                        color = theme.textMuted,
                    )
                }
                if (!showPacks) {
                    item(key = "packsOff") {
                        Notice(tr("settings.cosmetics.packsOff"), tr("common.show")) { prefs.showCosmeticPacks = true }
                    }
                }
                if (uploadsUnreadable) {
                    item(key = "unreadable") {
                        Notice(tr("settings.cosmetics.unreadable"), tr("common.retry")) { scope.launch { reloadUploads() } }
                    }
                }
                if (!supported) {
                    item(key = "unsupported") {
                        Text(
                            tr("settings.account.extendedProfileUnsupported"),
                            Modifier.padding(horizontal = WZ.Space.space6),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.danger,
                        )
                    }
                }
                item(key = "preview") {
                    LivePreview(kind, shown, ownName, me.orEmpty(), session.avatarUrl, statusText)
                }
                wornUrl?.let { url ->
                    item(key = "worn") {
                        val name = CosmeticBrowse.nameOf(kind, url, builtins.getValue(kind), wornItems, kindName(kind))
                        WornRow(tr("settings.cosmetics.kind.${kind.name}"), name, supported) { wear(kind, null) }
                    }
                }
                item(key = "tabs") { KindTabs(tab) { tab = it } }
                if (view.canSearch) {
                    item(key = "search") {
                        WizardSearchField(
                            query,
                            { query = it },
                            tr("settings.cosmetics.search"),
                            Modifier.padding(horizontal = WZ.Space.space6),
                        )
                    }
                }

                if (view.showUploads) {
                    val own = CosmeticBrowse.shown(view.own, "$kind/uploads" in expanded)
                    group(
                        "uploads",
                        (if (view.searching) emptyList<Cell>() else listOf<Cell>(Cell.Upload)) + own.map { Cell.Entry(it, own = true) },
                        view.own.size,
                    ) { Heading(tr("profile.cosmetics.myUploads")) }
                }
                for (entry in view.added) packGroup(entry, isAdded = true)
                if (view.builtin.isNotEmpty()) {
                    val own = CosmeticBrowse.shown(view.builtin, "$kind/builtin" in expanded)
                    group("builtin", own.map { Cell.Entry(it, own = false) }, view.builtin.size) { Heading(tr("profile.cosmetics.builtin")) }
                }
                if (view.more.isNotEmpty()) {
                    item(key = "more") { Heading(tr("settings.cosmetics.more"), Modifier.padding(top = WZ.Space.space5)) }
                    for (entry in view.more) packGroup(entry, isAdded = false)
                }

                when {
                    packsFailed -> item(key = "packsFailed") {
                        Notice(tr("settings.emojisStickers.packsLoadFailed"), tr("common.retry")) { scope.launch { reloadPacks() } }
                    }
                    packsLoading -> item(key = "loading") {
                        Text(tr("common.loading"), Modifier.padding(horizontal = WZ.Space.space6), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                    }
                    view.searching && view.nothing -> item(key = "noResults") {
                        Text(tr("common.noResults"), Modifier.padding(horizontal = WZ.Space.space6), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                    }
                }

                item(key = "showPacks") {
                    SettingsSection {
                        ToggleRow(
                            tr("settings.cosmetics.showPacks"),
                            showPacks,
                            { prefs.showCosmeticPacks = it },
                            note = tr("settings.cosmetics.showPacksDescription"),
                        )
                    }
                }
            }
        }
    }

    renaming?.let { item ->
        TextFieldDialog(
            tr("settings.cosmetics.renameTitle"),
            renameText,
            { renameText = it },
            "",
            tr("common.save"),
            onConfirm = { rename(item, renameText.trim()) },
            onDismiss = { renaming = null },
            plain = true,
            confirmEnabled = renameText.trim().isNotEmpty() && renameText.trim() != item.name,
        )
    }
    deleting?.let { item ->
        ConfirmDialog(
            L10n.format("settings.cosmetics.deleteTitle", item.name),
            tr("common.delete"),
            onConfirm = { delete(item) },
            onDismiss = { deleting = null },
            message = tr("settings.cosmetics.deleteBody"),
        )
    }
}

@Composable
private fun Heading(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.padding(horizontal = WZ.Space.space6).semantics { heading() },
        style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
        color = theme.textPrimary,
    )
}

/** A line of text with a button that does something about it */
@Composable
private fun Notice(text: String, action: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Text(text, Modifier.weight(1f), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        CapsuleButton(action, null, null, onClick)
    }
}

/** A small rounded button, at least 48 dp tall to touch */
@Composable
private fun CapsuleButton(text: String, icon: String?, description: String?, onClick: () -> Unit) {
    Box(
        Modifier
            .heightIn(min = 48.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { if (description != null) contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier
                .clip(CircleShape)
                .background(theme.fill)
                .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
        ) {
            if (icon != null) PhIcon(icon, size = WZ.SizeIcon.xs, tint = theme.control)
            Text(text, style = wizardFont(WZ.FontSize.sm, FontWeight.Medium), color = theme.control, maxLines = 1)
        }
    }
}

/** The name of a pack and the room it comes from; an added pack has a button to remove it, any other to add it */
@Composable
private fun PackHeader(name: String, source: String, added: Boolean, onAdd: () -> Unit, onRemove: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = WZ.Space.space6, end = WZ.Space.space3), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(
                name,
                Modifier.semantics { heading() },
                style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (source.isNotEmpty()) {
                Text(source, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (added) {
            IconAction("x", L10n.format("settings.cosmetics.removePack", name), tint = theme.textMuted, onClick = onRemove)
        } else {
            CapsuleButton(tr("common.add"), "plus", L10n.format("settings.cosmetics.addPack", name), onAdd)
        }
    }
}

/** The four kinds, the one shown underlined; when they do not fit in a row (large text, a long language) they wrap */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun KindTabs(selected: Int, onSelect: (Int) -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6).selectableGroup(),
        horizontalArrangement = Arrangement.SpaceEvenly,
    ) {
        KINDS.forEachIndexed { index, of ->
            val on = index == selected
            Box(
                Modifier
                    // As wide as its text; the line under it would otherwise take the whole row
                    .width(IntrinsicSize.Max)
                    .heightIn(min = 48.dp)
                    .selectable(selected = on, role = Role.Tab, onClick = { onSelect(index) }),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    tr("settings.cosmetics.tab.${of.name}"),
                    Modifier.padding(horizontal = WZ.Space.space4),
                    style = wizardFont(WZ.FontSize.sm, if (on) FontWeight.SemiBold else FontWeight.Medium),
                    color = if (on) theme.textPrimary else theme.textMuted,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (on) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(2.dp).background(theme.accent))
            }
        }
    }
}

/** What is worn in the kind shown: the kind, the name (even when its pack is gone) and a button to take it off */
@Composable
private fun WornRow(kindLabel: String, name: String, enabled: Boolean, onTakeOff: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = WZ.Space.space6, end = WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Text(kindLabel, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1)
        Text(
            name,
            Modifier.weight(1f),
            style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
            color = theme.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (enabled) IconAction("x", L10n.format("settings.cosmetics.takeOff", name), tint = theme.textMuted, onClick = onTakeOff)
    }
}

/**
 * What other people see of you with what is worn now, drawn by the same code as the profile sheet. The nameplate is not
 * on the card, so that tab shows a member list row instead. It takes no input.
 */
@Composable
private fun LivePreview(kind: CosmeticKind, worn: ExtendedProfile, name: String, userId: String, avatarUrl: String?, statusText: String?) {
    val context = LocalContext.current
    // Others who show packs see them, whatever this phone's switch says
    val cosmetics = remember(worn) { CosmeticCatalog.resolve(context, worn, showPacks = true) }
    val software = rememberHomeserverSoftware(userId)
    Box(Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6).clearAndSetSemantics {}) {
        if (kind == CosmeticKind.nameplate) {
            Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(WZ.Radius.lg)).background(theme.groupedRow)) {
                PersonRowOf(cosmetics, name, userId, avatarUrl, onClick = null)
            }
        } else {
            val shape = RoundedCornerShape(WZ.Radius.lg)
            ProfileSheetCard(
                userId,
                name,
                avatarUrl,
                worn,
                cosmetics,
                statusText,
                software,
                presence = "online",
                surface = Modifier.clip(shape).background(theme.groupedRow).border(WZ.BorderWidth.thin, theme.border, shape),
            )
        }
    }
}
