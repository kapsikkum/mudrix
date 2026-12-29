package chat.mudrix.android.ui.settings

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CosmeticKind
import chat.mudrix.android.matrix.CosmeticPackStore
import chat.mudrix.android.matrix.CosmeticPacks
import chat.mudrix.android.matrix.CosmeticUploads
import chat.mudrix.android.matrix.ExtendedProfile
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.writeProfileField
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog
import chat.mudrix.android.ui.cosmetics.BuiltinEffects
import chat.mudrix.android.ui.cosmetics.CosmeticImage
import chat.mudrix.android.ui.cosmetics.DecorationOverlay
import chat.mudrix.android.ui.cosmetics.FrameBox
import chat.mudrix.android.ui.cosmetics.NameplateBox
import chat.mudrix.android.ui.cosmetics.ProfileCosmeticsCache
import chat.mudrix.android.ui.people.SheetBar
import chat.mudrix.android.ui.people.TextFieldDialog
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.ui.trPlural
import chat.mudrix.tokens.WZ

private val KINDS = CosmeticPacks.KINDS

/** The profile field a kind is stored under, written under both of its key names */
private fun keysOf(kind: CosmeticKind) = when (kind) {
    CosmeticKind.decoration -> ProfileFields.DECORATION_KEYS
    CosmeticKind.effect -> ProfileFields.EFFECT_KEYS
    CosmeticKind.nameplate -> ProfileFields.NAMEPLATE_KEYS
    CosmeticKind.profile_frame -> ProfileFields.FRAME_KEYS
}

private fun valueOf(profile: ExtendedProfile, kind: CosmeticKind): CosmeticPacks.Value? = when (kind) {
    CosmeticKind.decoration -> profile.avatarDecoration
    CosmeticKind.effect -> profile.profileEffect
    CosmeticKind.nameplate -> profile.nameplate
    CosmeticKind.profile_frame -> profile.profileFrame
}

private fun withValue(profile: ExtendedProfile, kind: CosmeticKind, value: CosmeticPacks.Value?) = when (kind) {
    CosmeticKind.decoration -> profile.copy(avatarDecoration = value)
    CosmeticKind.effect -> profile.copy(profileEffect = value)
    CosmeticKind.nameplate -> profile.copy(nameplate = value)
    CosmeticKind.profile_frame -> profile.copy(profileFrame = value)
}

/** The stored key a pick is compared with: the id of shipped art, or a pack item's media URL */
private fun storedKey(value: CosmeticPacks.Value?): String? = when (value) {
    is CosmeticPacks.Value.Id -> value.id
    is CosmeticPacks.Value.Media -> value.url.takeIf { it.isNotEmpty() }
    null -> null
}

/** The text of a kind's upload button */
private fun uploadLabelKey(kind: CosmeticKind) = when (kind) {
    CosmeticKind.decoration -> "profile.decoration.uploadDecoration"
    CosmeticKind.effect -> "profile.effect.uploadEffectOrBorder"
    CosmeticKind.nameplate -> "profile.nameplate.upload"
    CosmeticKind.profile_frame -> "profile.frame.upload"
}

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
 * animated, and it is named after the file. Both the picker on the Account page and Settings > Cosmetics come here.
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
    val fileName = name ?: uri.lastPathSegment?.substringAfterLast('/') ?: kind.name
    return CosmeticPackStore.uploadPersonal(session, kind, data, mimetype, fileName)
}

/** "Profile cosmetics" (on the Account page): pick the avatar decoration, nameplate, frame and effect other Mudrix users see */
@Composable
internal fun CosmeticsSection() {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var profile by remember { mutableStateOf(ExtendedProfile()) }
    var packs by remember { mutableStateOf(listOf<CosmeticPacks.Pack>()) }
    var picking by remember { mutableStateOf<CosmeticKind?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var uploadKind by remember { mutableStateOf<CosmeticKind?>(null) }
    var uploading by remember { mutableStateOf(false) }
    val me = session.userId ?: return
    val showPacks = prefs.showCosmeticPacks

    suspend fun reloadProfile() {
        val client = session.client ?: return
        runCatching { client.profileFields(me) }.getOrNull()?.let { profile = ProfileFields.parse(it) }
    }

    suspend fun reloadPacks() {
        if (!showPacks) {
            packs = emptyList()
            return
        }
        runCatching { listOfNotNull(CosmeticPackStore.personal(session)) + CosmeticPackStore.subscribed(session) }
            .onSuccess { packs = it }
            .onFailure { error = L10n.format("settings.emojisStickers.packsLoadFailed") }
    }

    LaunchedEffect(session.client, me) { reloadProfile() }
    LaunchedEffect(session.client, showPacks) { reloadPacks() }

    // A picked picture becomes a custom cosmetic of the kind the sheet was opened for, and is worn at once
    val pick = chat.mudrix.android.ui.people.rememberImagePicker { uri ->
        val kind = uploadKind ?: return@rememberImagePicker
        scope.launch {
            uploading = true
            try {
                val uploaded = uploadCosmetic(session, context, uri, kind)
                session.writeProfileField(keysOf(kind), JsonPrimitive(uploaded.url))
                profile = withValue(profile, kind, CosmeticPacks.Value.Media(uploaded.url))
                ProfileCosmeticsCache.invalidate(me)
                reloadPacks()
                picking = null
                error = null
                CopyToast.show(uploadedText(kind, uploaded.body))
            } catch (e: UploadRejected) {
                error = e.message
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.text)
            } finally {
                uploading = false
                uploadKind = null
            }
        }
    }

    fun choose(kind: CosmeticKind, value: CosmeticPacks.Value?, stored: JsonPrimitive? = null) {
        scope.launch {
            try {
                val content = when {
                    value == null -> null
                    stored != null -> stored
                    value is CosmeticPacks.Value.Id -> JsonPrimitive(value.id)
                    else -> JsonPrimitive((value as CosmeticPacks.Value.Media).url)
                }
                session.writeProfileField(keysOf(kind), content)
                profile = withValue(profile, kind, value)
                ProfileCosmeticsCache.invalidate(me)
                picking = null
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.message ?: "")
            }
        }
    }

    fun chooseItem(item: CosmeticPacks.Item) {
        scope.launch {
            try {
                session.writeProfileField(keysOf(item.kind), CosmeticPacks.valueOf(item))
                profile = withValue(profile, item.kind, CosmeticPacks.parseValue(CosmeticPacks.valueOf(item)))
                ProfileCosmeticsCache.invalidate(me)
                picking = null
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.message ?: "")
            }
        }
    }

    fun selectionName(kind: CosmeticKind): String? {
        val value = valueOf(profile, kind) ?: return null
        val key = storedKey(value) ?: return null
        for (pack in packs) {
            for (item in CosmeticPacks.itemsOfKind(pack, kind)) if (item.url == key) return item.name
        }
        return when (value) {
            is CosmeticPacks.Value.Id -> builtinName(kind, value.id)
            is CosmeticPacks.Value.Media -> L10n.format("profile.cosmetics.unsubscribedPackItem")
        }
    }

    SettingsSection(tr("profile.cosmetics.title"), note = tr("settings.cosmetics.note")) {
        if (!showPacks) {
            SettingsItem { Text(tr("settings.cosmetics.packsOff"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted) }
            SettingsDivider()
        }
        for (kind in KINDS) {
            CosmeticRow(tr("settings.cosmetics.kindPlural.${kind.name}"), selectionName(kind)) { picking = kind }
            if (kind != KINDS.last()) SettingsDivider()
        }
        error?.let {
            SettingsDivider()
            SettingsItem { Text(it, style = wizardFont(WZ.FontSize.sm), color = theme.error) }
        }
    }

    picking?.let { kind ->
        WizardSheet({ picking = null }) {
            SheetBar(
                tr("settings.cosmetics.kindPlural.${kind.name}"),
                trailing = { BarTextButton(tr("common.done"), { picking = null }, bold = true) },
            )
            CosmeticGrid(
                kind,
                profile,
                packs,
                session.displayName ?: me,
                session.avatarUrl,
                ::choose,
                ::chooseItem,
                uploading = uploading,
                onUpload = { uploadKind = kind; pick() },
            )
        }
    }
}

/** Settings > Cosmetics: your own uploads, the pack switch and what you are subscribed to, like the web's `settings/cosmetics` page */
@Composable
internal fun CosmeticsSettings(onBack: () -> Unit) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var packs by remember { mutableStateOf(listOf<CosmeticPacks.Pack>()) }
    var uploads by remember { mutableStateOf(listOf<CosmeticPacks.Item>()) }
    var uploadsUnreadable by remember { mutableStateOf(false) }
    var profile by remember { mutableStateOf(ExtendedProfile()) }
    var selectingPacks by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var uploadKind by remember { mutableStateOf<CosmeticKind?>(null) }
    var uploading by remember { mutableStateOf<CosmeticKind?>(null) }
    var renaming by remember { mutableStateOf<CosmeticPacks.Item?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deleting by remember { mutableStateOf<CosmeticPacks.Item?>(null) }
    val me = session.userId
    val showPacks = prefs.showCosmeticPacks

    suspend fun reloadPacks() {
        if (!showPacks) {
            packs = emptyList()
            error = null
            return
        }
        runCatching { CosmeticPackStore.subscribed(session) }
            .onSuccess { packs = it; error = null }
            .onFailure { error = L10n.format("settings.emojisStickers.packsLoadFailed") }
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

    // What is worn comes from the server each time it matters, so a stale screen never wears or removes the wrong thing
    suspend fun freshProfile(): ExtendedProfile {
        val client = session.client ?: throw IllegalStateException("not signed in")
        val id = me ?: throw IllegalStateException("not signed in")
        profile = ProfileFields.parse(client.profileFields(id))
        return profile
    }

    // Wearing may fall back to what is shown when the profile cannot be read
    suspend fun shownProfile(): ExtendedProfile = try {
        freshProfile()
    } catch (_: Exception) {
        profile
    }

    LaunchedEffect(session.client, me) { shownProfile() }
    LaunchedEffect(session.client) { reloadUploads() }
    LaunchedEffect(session.client, showPacks) { reloadPacks() }

    val pick = chat.mudrix.android.ui.people.rememberImagePicker { uri ->
        val kind = uploadKind ?: return@rememberImagePicker
        scope.launch {
            uploading = kind
            try {
                val uploaded = uploadCosmetic(session, context, uri, kind)
                reloadUploads()
                error = null
                CopyToast.show(uploadedText(kind, uploaded.body))
            } catch (e: UploadRejected) {
                error = e.message
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.text)
            } finally {
                uploading = null
                uploadKind = null
            }
        }
    }

    fun togglePack(pack: CosmeticPacks.Pack, on: Boolean) {
        val roomId = pack.roomId ?: return
        scope.launch {
            try {
                CosmeticPackStore.updateSubscriptions(session) { CosmeticPacks.withSubscription(it, roomId, pack.stateKey, on) }
                reloadPacks()
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.message ?: "")
            }
        }
    }

    fun toggleWear(item: CosmeticPacks.Item) {
        scope.launch {
            try {
                val worn = storedKey(valueOf(shownProfile(), item.kind)) == item.url
                val stored = if (worn) null else CosmeticPacks.valueOf(item)
                session.writeProfileField(keysOf(item.kind), stored)
                profile = withValue(profile, item.kind, stored?.let { CosmeticPacks.parseValue(it) })
                if (me != null) ProfileCosmeticsCache.invalidate(me)
                error = null
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.text)
            }
        }
    }

    fun rename(item: CosmeticPacks.Item, body: String) {
        scope.launch {
            try {
                CosmeticPackStore.renamePersonal(session, item.shortcode, body)
                reloadUploads()
                error = null
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.text)
            }
        }
    }

    fun delete(item: CosmeticPacks.Item) {
        scope.launch {
            try {
                // Taken off first: a failure after this leaves an upload that is still there, never a worn one that is gone
                if (storedKey(valueOf(freshProfile(), item.kind)) == item.url) {
                    session.writeProfileField(keysOf(item.kind), null)
                    profile = withValue(profile, item.kind, null)
                    if (me != null) ProfileCosmeticsCache.invalidate(me)
                    if (storedKey(valueOf(freshProfile(), item.kind)) == item.url) {
                        throw IllegalStateException(L10n.format("common.somethingWentWrong"))
                    }
                }
                CosmeticPackStore.deletePersonal(session, item.shortcode)
                reloadUploads()
                error = null
            } catch (e: Exception) {
                error = L10n.format("common.saveFailed", e.text)
            }
        }
    }

    @Composable
    fun packSource(pack: CosmeticPacks.Pack): String =
        pack.roomId?.let { session.roomList?.room(it)?.name ?: it } ?: tr("profile.cosmetics.myUploads")

    SettingsPage(tr("settings.cosmetics.title"), onBack) {
        SettingsSection(note = tr("settings.cosmetics.note")) {
            ToggleRow(
                tr("settings.cosmetics.showPacks"),
                showPacks,
                { prefs.showCosmeticPacks = it },
                note = tr("settings.cosmetics.showPacksDescription"),
            )
            if (!showPacks) {
                SettingsDivider()
                SettingsItem { Text(tr("settings.cosmetics.packsOff"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted) }
            } else {
                SettingsDivider()
                RowFrame(onClick = { selectingPacks = true }) {
                    RowLabel(tr("settings.emojisStickers.selectPacks"), tr("settings.cosmetics.hint"), Modifier.weight(1f))
                    PhIcon("caret-right", size = WZ.SizeIcon.sm, tint = theme.textMuted)
                }
            }
        }

        if (uploadsUnreadable) {
            StatusText(tr("settings.cosmetics.unreadable"))
            RowFrame(onClick = { scope.launch { reloadUploads() } }) {
                RowLabel(tr("common.retry"), null, Modifier.weight(1f))
                PhIcon("arrow-clockwise", size = WZ.SizeIcon.sm, tint = theme.textMuted)
            }
        }

        for (kind in KINDS) {
            val mine = uploads.filter { it.kind == kind }
            val ofKind = packs.filter { CosmeticPacks.itemsOfKind(it, kind).isNotEmpty() }
            SettingsSection(tr("settings.cosmetics.kindPlural.${kind.name}")) {
                RowFrame(onClick = { if (uploading == null) { uploadKind = kind; pick() } }) {
                    RowLabel(
                        if (uploading == kind) tr("attachment.uploading") else tr(uploadLabelKey(kind)),
                        null,
                        Modifier.weight(1f),
                    )
                    PhIcon("upload-simple", size = WZ.SizeIcon.sm, tint = theme.textMuted)
                }
                SettingsDivider()
                SubHeading(tr("profile.cosmetics.myUploads"))
                if (mine.isNotEmpty()) {
                    SettingsItem {
                        UploadGrid(
                            kind,
                            mine,
                            storedKey(valueOf(profile, kind)),
                            session.displayName ?: me.orEmpty(),
                            session.avatarUrl,
                            onWear = ::toggleWear,
                            onRename = { renaming = it; renameText = it.name },
                            onDelete = { deleting = it },
                        )
                    }
                } else if (!uploadsUnreadable) {
                    SettingsItem {
                        Text(
                            L10n.format("settings.cosmetics.noUploads", CosmeticUploads.maxMb(kind)),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                        )
                    }
                }
                if (showPacks) {
                    SettingsDivider()
                    SubHeading(tr("settings.cosmetics.packs"))
                    if (ofKind.isEmpty()) {
                        SettingsItem { Text(tr("settings.cosmetics.empty"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted) }
                    } else {
                        ofKind.forEachIndexed { index, pack ->
                            if (index > 0) SettingsDivider()
                            SettingsItem {
                                Text(pack.displayName, style = wizardFont(WZ.FontSize.md), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    packSource(pack) + " · " + trPlural(
                                        "settings.emojisStickers.imageCount",
                                        CosmeticPacks.itemsOfKind(pack, kind).size,
                                        CosmeticPacks.itemsOfKind(pack, kind).size,
                                    ),
                                    style = wizardFont(WZ.FontSize.sm),
                                    color = theme.textMuted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }

        error?.let { message ->
            StatusText(message)
            if (showPacks) {
                RowFrame(onClick = { scope.launch { reloadPacks() } }) {
                    RowLabel(tr("common.retry"), null, Modifier.weight(1f))
                    PhIcon("arrow-clockwise", size = WZ.SizeIcon.sm, tint = theme.textMuted)
                }
            }
        }
    }

    if (selectingPacks && showPacks) SelectPacksSheet({ selectingPacks = false }, ::togglePack)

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
            confirmEnabled = renameText.trim().isNotEmpty(),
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
private fun SubHeading(text: String) {
    Text(
        text,
        Modifier.padding(start = WZ.Space.space5, end = WZ.Space.space5, top = WZ.Space.space4),
        style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
        color = theme.textMuted,
    )
}

/** The person's uploads of one kind as a grid; the one being worn is marked */
@Composable
private fun UploadGrid(
    kind: CosmeticKind,
    items: List<CosmeticPacks.Item>,
    wornKey: String?,
    name: String,
    avatarUrl: String?,
    onWear: (CosmeticPacks.Item) -> Unit,
    onRename: (CosmeticPacks.Item) -> Unit,
    onDelete: (CosmeticPacks.Item) -> Unit,
) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val spacing = WZ.Space.space4
        val columns = maxOf(1, ((maxWidth + spacing) / ((if (kind == CosmeticKind.decoration) 96.dp else 150.dp) + spacing)).toInt())
        Column(verticalArrangement = Arrangement.spacedBy(spacing)) {
            items.chunked(columns).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(spacing)) {
                    row.forEach { item ->
                        Box(Modifier.weight(1f)) {
                            UploadCell(kind, item, wornKey == item.url, name, avatarUrl, onWear, onRename, onDelete)
                        }
                    }
                    repeat(columns - row.size) { Box(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
private fun UploadCell(
    kind: CosmeticKind,
    item: CosmeticPacks.Item,
    worn: Boolean,
    name: String,
    avatarUrl: String?,
    onWear: (CosmeticPacks.Item) -> Unit,
    onRename: (CosmeticPacks.Item) -> Unit,
    onDelete: (CosmeticPacks.Item) -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    val action = L10n.format(if (worn) "settings.cosmetics.takeOff" else "settings.cosmetics.wear", item.name)
    Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
        Tile(worn, { onWear(item) }, action) {
            Preview(kind, CosmeticPacks.parseValue(CosmeticPacks.valueOf(item)), name, avatarUrl, item.name)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (worn) tr("settings.cosmetics.wearing") else "",
                Modifier.weight(1f).padding(start = WZ.Space.space2),
                style = wizardFont(WZ.FontSize.xs, FontWeight.SemiBold),
                color = theme.accent,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Box {
                IconAction("dots-three", tr("common.more"), PhWeight.bold, theme.textMuted) { menuOpen = true }
                WizardMenu(
                    menuOpen,
                    { menuOpen = false },
                    listOf(
                        MenuItem(tr("settings.cosmetics.rename"), "pencil-simple") { onRename(item) },
                        MenuItem(tr("common.delete"), "trash", destructive = true) { onDelete(item) },
                    ),
                )
            }
        }
    }
}

@Composable
private fun CosmeticRow(label: String, value: String?, onClick: () -> Unit) {
    RowFrame(onClick = onClick) {
        RowLabel(label, value ?: tr("profile.decoration.none"), Modifier.weight(1f))
        PhIcon("caret-right", size = WZ.SizeIcon.sm, tint = theme.textMuted)
    }
}

/** The name shipped art is shown under: a decoration's `profile.decoration.<camelCaseId>`, or the web's effect keys */
internal fun decorationName(id: String): String = builtinName(CosmeticKind.decoration, id)

private fun builtinName(kind: CosmeticKind, id: String): String {
    val prefix = if (kind == CosmeticKind.effect) "profile.effect" else "profile.decoration"
    val camel = id.split('-').mapIndexed { i, part -> if (i == 0) part else part.replaceFirstChar { it.uppercase() } }.joinToString("")
    val key = "$prefix.$camel"
    val text = L10n.format(key)
    return if (text == key || text.isEmpty()) id.replace('-', ' ').replaceFirstChar { it.uppercase() } else text
}

/** One row in the picker: a group's heading, or a cosmetic to pick */
private sealed interface GridEntry {
    data class Header(val name: String, val source: String?) : GridEntry
    data class Item(val url: String, val label: String, val value: CosmeticPacks.Value?) : GridEntry
    data class Pick(val item: CosmeticPacks.Item) : GridEntry
}

@Composable
private fun CosmeticGrid(
    kind: CosmeticKind,
    profile: ExtendedProfile,
    packs: List<CosmeticPacks.Pack>,
    name: String,
    avatarUrl: String?,
    onChoose: (CosmeticKind, CosmeticPacks.Value?, JsonPrimitive?) -> Unit,
    onChooseItem: (CosmeticPacks.Item) -> Unit,
    uploading: Boolean,
    onUpload: () -> Unit,
) {
    val context = LocalContext.current
    val session = LocalSession.current
    val selected = storedKey(valueOf(profile, kind))
    val roomName = { roomId: String -> session.roomList?.room(roomId)?.name ?: roomId }

    val builtins: List<GridEntry.Item> = remember(kind) {
        when (kind) {
            CosmeticKind.decoration -> CosmeticCatalog.decorations(context).map { id ->
                GridEntry.Item(id, decorationName(id), CosmeticPacks.Value.Id(id))
            }
            CosmeticKind.effect -> BuiltinEffects.DRAWN_IDS.map { id ->
                GridEntry.Item(id, builtinName(CosmeticKind.effect, id), CosmeticPacks.Value.Id(id))
            }
            CosmeticKind.nameplate -> CosmeticCatalog.nameplates(context).map { plate ->
                GridEntry.Item(plate.id, plate.name, CosmeticPacks.Value.Id(plate.id))
            }
            CosmeticKind.profile_frame -> CosmeticCatalog.frames(context).map { frame ->
                GridEntry.Item(frame.id, frame.name, CosmeticPacks.Value.Id(frame.id))
            }
        }
    }

    val entries = ArrayList<GridEntry>()
    entries += GridEntry.Item("", tr("profile.decoration.none"), null)
    if (builtins.isNotEmpty()) {        entries += GridEntry.Header(tr("profile.cosmetics.builtin"), null)
        entries += builtins
    }
    for (pack in packs) {
        val items = CosmeticPacks.itemsOfKind(pack, kind)
        if (items.isEmpty()) continue
        val source = if (pack.roomId == null) tr("profile.cosmetics.myUploads") else roomName(pack.roomId)
        entries += GridEntry.Header(pack.displayName, source)
        items.forEach { entries += GridEntry.Pick(it) }
    }

    LazyVerticalGrid(
        GridCells.Adaptive(if (kind == CosmeticKind.decoration) 96.dp else 150.dp),
        Modifier.fillMaxWidth().background(theme.groupedBackground),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(WZ.Space.space5),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            RowFrame(onClick = { if (!uploading) onUpload() }) {
                RowLabel(
                    if (uploading) {
                        tr("attachment.uploading")
                    } else {
                        tr(uploadLabelKey(kind))
                    },
                    null,
                    Modifier.weight(1f),
                )
                PhIcon("upload-simple", size = WZ.SizeIcon.sm, tint = theme.textMuted)
            }
        }
        items(
            entries,
            span = { entry -> if (entry is GridEntry.Header) GridItemSpan(maxLineSpan) else GridItemSpan(1) },
        ) { entry ->
            when (entry) {
                is GridEntry.Header -> Column(Modifier.fillMaxWidth().padding(top = WZ.Space.space3)) {
                    Text(entry.name, style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    entry.source?.let {
                        Text(it, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                is GridEntry.Item -> Tile(selected = entry.url.isNotEmpty() && entry.url == selected, onClick = {
                    onChoose(kind, entry.value, entry.url.takeIf { it.isNotEmpty() }?.let(::JsonPrimitive))
                }) {
                    Preview(kind, entry.value, name, avatarUrl, entry.label)
                }
                is GridEntry.Pick -> Tile(selected = entry.item.url == selected, onClick = { onChooseItem(entry.item) }) {
                    Preview(kind, CosmeticPacks.parseValue(CosmeticPacks.valueOf(entry.item)), name, avatarUrl, entry.item.name)
                }
            }
        }
    }
}

@Composable
private fun Preview(kind: CosmeticKind, value: CosmeticPacks.Value?, name: String, avatarUrl: String?, label: String) {
    val context = LocalContext.current
    when (kind) {
        CosmeticKind.decoration -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            Box(contentAlignment = Alignment.Center) {
                Avatar(name, avatarUrl, WZ.SizeAvatar.md, id = LocalSession.current.userId)
                DecorationOverlay(CosmeticCatalog.decoration(context, value), WZ.SizeAvatar.md, animate = true)
            }
            Text(label, style = wizardFont(WZ.FontSize.xs), color = theme.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        CosmeticKind.nameplate -> {
            NameplateBox(CosmeticCatalog.nameplate(context, value), Modifier.fillMaxWidth().height(56.dp).clip(RoundedCornerShape(WZ.Radius.md))) {
                Text(label, Modifier.align(Alignment.CenterStart).padding(start = WZ.Space.space4), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textPrimary, maxLines = 1)
            }
        }
        CosmeticKind.profile_frame -> FrameBox(
            CosmeticCatalog.frame(context, value),
            Modifier.fillMaxWidth().height(72.dp),
        ) {
            Text(label, Modifier.align(Alignment.Center), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textPrimary, textAlign = TextAlign.Center, maxLines = 1)
        }
        CosmeticKind.effect -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            Box(Modifier.size(WZ.SizeAvatar.md).clip(RoundedCornerShape(WZ.Radius.md)).background(theme.fill), contentAlignment = Alignment.Center) {
                val art = CosmeticCatalog.effect(value)
                if (art != null) {
                    CosmeticImage(art, Modifier.size(WZ.SizeAvatar.md), animate = true, width = 240)
                } else {
                    PhIcon("sparkle", size = WZ.SizeIcon.md, tint = theme.accent)
                }
            }
            Text(label, style = wizardFont(WZ.FontSize.xs), color = theme.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun Tile(selected: Boolean, onClick: () -> Unit, description: String? = null, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(WZ.Radius.lg)
    Box(
        Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {
                this.selected = selected
                if (description != null) contentDescription = description
            }
            .clip(shape)
            .background(theme.fill)
            .border(BorderStroke(if (selected) WZ.BorderWidth.thick else WZ.BorderWidth.thin, if (selected) theme.accent else theme.border), shape)
            .clickable(onClick = onClick)
            .padding(WZ.Space.space3),
        contentAlignment = Alignment.Center,
    ) { content() }
}

@Composable
private fun SelectPacksSheet(onDismiss: () -> Unit, onToggle: (CosmeticPacks.Pack, Boolean) -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var packs by remember { mutableStateOf(listOf<CosmeticPacks.Pack>()) }
    var subscribed by remember { mutableStateOf(setOf<String>()) }
    var loading by remember { mutableStateOf(true) }
    var failed by remember { mutableStateOf(false) }

    suspend fun load() {
        loading = true
        failed = false
        try {
            subscribed = CosmeticPacks.subscribedRefs(CosmeticPackStore.subscriptions(session))
                .map { "${it.roomId}|${it.stateKey}" }
                .toSet()
            packs = CosmeticPackStore.discoverable(session)
        } catch (_: Exception) {
            failed = true
        } finally {
            loading = false
        }
    }

    LaunchedEffect(Unit) { load() }

    WizardSheet(onDismiss) {
        SheetBar(tr("settings.emojisStickers.selectPacks"), leading = { CloseButton(onDismiss) })
        LazyColumn(Modifier.fillMaxWidth().fillMaxHeight(0.85f).background(theme.bgSecondary).navigationBarsPadding()) {
            if (loading) {
                item {
                    Text(
                        tr("common.loading"),
                        Modifier.padding(WZ.Space.space6),
                        style = wizardFont(WZ.FontSize.md),
                        color = theme.textMuted,
                    )
                }
            } else if (failed) {
                item {
                    Text(tr("settings.emojisStickers.packsLoadFailed"), Modifier.padding(WZ.Space.space6), style = wizardFont(WZ.FontSize.md), color = theme.error)
                    BarTextButton(tr("common.retry"), { scope.launch { load() } }, bold = true)
                }
            } else if (packs.isEmpty()) {
                item {
                    Text(tr("settings.emojisStickers.noPacksFound"), Modifier.padding(WZ.Space.space6), style = wizardFont(WZ.FontSize.lg), color = theme.textMuted)
                }
            }
            itemsIndexed(packs, key = { _, pack -> "${pack.roomId}|${pack.stateKey}" }) { _, pack ->
                val roomId = pack.roomId ?: return@itemsIndexed
                val id = "$roomId|${pack.stateKey}"
                val isSubscribed = id in subscribed
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(theme.bgPrimary)
                        .clickable {
                            val on = !isSubscribed
                            subscribed = if (on) subscribed + id else subscribed - id
                            onToggle(pack, on)
                        }
                        .padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                        Text(pack.displayName, style = wizardFont(WZ.FontSize.md, FontWeight.Medium), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            "${session.roomList?.room(roomId)?.name ?: roomId} · ${trPlural("settings.emojisStickers.imageCount", pack.items.size, pack.items.size)}",
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    PhIcon(
                        "star",
                        if (isSubscribed) PhWeight.fill else PhWeight.regular,
                        tint = if (isSubscribed) theme.accent else theme.textMuted,
                    )
                }
            }
        }
    }
}
