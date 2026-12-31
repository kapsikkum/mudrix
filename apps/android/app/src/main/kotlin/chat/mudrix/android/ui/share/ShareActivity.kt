package chat.mudrix.android.ui.share

import android.content.ContentResolver
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.lifecycle.lifecycleScope
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.MainActivity
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.MatrixSession
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.matrix.MessageNotifier
import chat.mudrix.android.matrix.ShareSender
import chat.mudrix.android.matrix.SharedFile
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.avatarId
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardTextField
import chat.mudrix.android.ui.applyCaptureBlock
import chat.mudrix.android.ui.followReducedMotion
import chat.mudrix.android.ui.room.RoomTargetName
import chat.mudrix.android.ui.theme.MudrixThemeRoot
import chat.mudrix.android.ui.theme.rememberAppTheme
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.util.safeFileName
import chat.mudrix.core.RoomSummary
import chat.mudrix.tokens.WZ

/** Leaves room for the UUID prefix inside Android's 255-byte file name limit */
private const val SHARED_NAME_BYTES = 200

/**
 * "Share to Mudrix" from other apps (text, links, images, files): pick a room, add a message,
 * send. Sending continues in the app, which opens the room.
 */
class ShareActivity : ComponentActivity() {
    private val app get() = application as MudrixApplication

    private var items by mutableStateOf(listOf<ShareItem>())
    private var message by mutableStateOf("")
    private var loading by mutableStateOf(true)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        lifecycleScope.launch { app.session.restore() }
        lifecycleScope.launch { load(intent) }
        followReducedMotion()
        applyCaptureBlock(app.prefs.blockScreenCapture)
        setContent {
            CompositionLocalProvider(LocalSession provides app.session, LocalPrefs provides app.prefs) {
                MudrixThemeRoot(rememberAppTheme(app.prefs)) {
                    val media = if (app.session.state == MatrixSession.State.LoggedIn) app.session.media else null
                    CompositionLocalProvider(LocalMedia provides media) {
                        ShareScreen(
                            intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID),
                            items,
                            ::remove,
                            message,
                            { message = it },
                            loading,
                            onCancel = ::finish,
                            onSend = ::send,
                        )
                    }
                }
            }
        }
    }

    private suspend fun load(intent: Intent) {
        val streams = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(intent.stream())
            Intent.ACTION_SEND_MULTIPLE -> intent.streams()
            else -> emptyList()
        }
        // Previews are made from the copies, so they only ever come from content:// streams (see copy)
        items = withContext(Dispatchers.IO) {
            streams.mapNotNull(::copy).map { file ->
                val preview = when {
                    file.mimetype.startsWith("image/") -> preview(file.file)
                    file.mimetype.startsWith("video/") -> videoFrame(file.file)
                    else -> null
                }
                ShareItem(file, preview)
            }
        }
        val text = listOfNotNull(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()).filter { it.isNotBlank() }
        message = text.joinToString("\n")
        loading = false
    }

    @Suppress("DEPRECATION")
    private fun Intent.stream(): Uri? =
        if (Build.VERSION.SDK_INT >= 33) getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else getParcelableExtra(Intent.EXTRA_STREAM)

    @Suppress("DEPRECATION")
    private fun Intent.streams(): List<Uri> =
        (if (Build.VERSION.SDK_INT >= 33) getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else getParcelableArrayListExtra(Intent.EXTRA_STREAM))
            .orEmpty()

    /** The grant to read a shared file ends with this screen, so copy it out */
    private fun copy(uri: Uri): SharedFile? = runCatching {
        // A `file://` path would be read with this app's own rights, its private files included
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return null
        val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        } ?: uri.lastPathSegment ?: "file"
        val mimetype = contentResolver.getType(uri) ?: "application/octet-stream"
        val folder = File(cacheDir, "share").apply { mkdirs() }
        // The UUID keeps the cache file unique; the original name stays the display and sent name
        val file = File(folder, "${UUID.randomUUID()}-${safeFileName(name, SHARED_NAME_BYTES)}")
        contentResolver.openInputStream(uri)?.use { input -> file.outputStream().use { input.copyTo(it) } } ?: return null
        var width: Long? = null
        var height: Long? = null
        if (mimetype.startsWith("image/")) {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, bounds)
            if (bounds.outWidth > 0) {
                val rotated = file.inputStream().use(MediaMetadata::isRotated)
                width = (if (rotated) bounds.outHeight else bounds.outWidth).toLong()
                height = (if (rotated) bounds.outWidth else bounds.outHeight).toLong()
            }
        }
        SharedFile(file, name, mimetype, width, height)
    }.getOrNull()

    private fun preview(file: File): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= 256 && bounds.outHeight / (sample * 2) >= 256) sample *= 2
        return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    private fun videoFrame(file: File): Bitmap? = runCatching {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.path)
            retriever.frameAtTime?.let { frame ->
                val scale = 240f / maxOf(frame.width, frame.height)
                if (scale < 1f) Bitmap.createScaledBitmap(frame, (frame.width * scale).toInt(), (frame.height * scale).toInt(), true) else frame
            }
        } finally {
            retriever.release()
        }
    }.getOrNull()

    private fun remove(item: ShareItem) {
        items = items - item
        item.shared.file.delete()
    }

    private fun send(rooms: List<RoomSummary>) {
        val text = message.trim()
        ShareSender.send(rooms.map { it.id }, text.ifEmpty { null }, items.map { it.shared })
        // Only a share to a single room opens it
        rooms.singleOrNull()?.let { room ->
            MessageNotifier.shared.roomToOpen = room.id
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }
}

private data class ShareItem(val shared: SharedFile, val preview: Bitmap?)

@Composable
private fun ShareScreen(
    suggestedRoom: String?,
    items: List<ShareItem>,
    onRemove: (ShareItem) -> Unit,
    message: String,
    onMessageChange: (String) -> Unit,
    loading: Boolean,
    onCancel: () -> Unit,
    onSend: (List<RoomSummary>) -> Unit,
) {
    val session = LocalSession.current
    var search by remember { mutableStateOf("") }
    var selectedIds by remember { mutableStateOf(listOfNotNull(suggestedRoom)) }
    val roomList = session.roomList
    val allRooms = roomList?.joinedRooms.orEmpty().take(200).sortedByDescending { it.id == suggestedRoom }
    val selected = selectedIds.mapNotNull { id -> allRooms.firstOrNull { it.id == id && it.canPost } }
    val rooms = if (search.isEmpty()) allRooms else allRooms.filter { it.displayName.contains(search, ignoreCase = true) }
    val restoring = session.state == MatrixSession.State.Restoring || (roomList != null && !roomList.isLoaded)
    val canSend = selected.isNotEmpty() && !loading && (items.isNotEmpty() || message.isNotBlank())

    Column(Modifier.fillMaxSize().background(theme.bgPrimary).imePadding()) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(theme.bgPrimary)
                .statusBarsPadding()
                .height(WZ.Space.space11)
                .padding(horizontal = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CloseButton(onCancel)
            Text(
                tr("app.name"),
                Modifier.weight(1f),
                style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold),
                color = theme.textPrimary,
                textAlign = TextAlign.Center,
                maxLines = 1,
            )
            BarTextButton(tr("common.send"), { onSend(selected) }, enabled = canSend, bold = true)
        }
        WizardTextField(
            search,
            { search = it },
            tr("share.searchRooms"),
            Modifier.background(theme.bgPrimary).padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space2),
        )
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = WZ.Space.space8)) {
            item(key = "content") {
                GroupedSection {
                    if (items.isNotEmpty()) {
                        LazyRow(
                            contentPadding = PaddingValues(start = WZ.Space.space5, end = WZ.Space.space5, top = WZ.Space.space5, bottom = WZ.Space.space4),
                            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                        ) {
                            items(items, key = { it.shared.file.path }) { item ->
                                ShareTile(item, if (items.size > 1) ({ onRemove(item) }) else null)
                            }
                        }
                        RowDivider()
                    }
                    WizardTextField(
                        message,
                        onMessageChange,
                        tr("share.messagePlaceholder"),
                        Modifier.padding(WZ.Space.space3),
                        singleLine = false,
                    )
                }
            }
            item(key = "rooms") {
                GroupedSection(header = tr("share.sendTo")) {
                    when {
                        restoring -> Box(Modifier.fillMaxWidth().padding(WZ.Space.space6), contentAlignment = Alignment.Center) { Spinner() }
                        allRooms.isEmpty() -> Text(
                            tr("share.noRoomsHint"),
                            Modifier.padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                            style = wizardFont(WZ.FontSize.lg),
                            color = theme.textMuted,
                        )
                    }
                    rooms.forEachIndexed { index, room ->
                        if (index > 0) RowDivider()
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = WZ.Space.space11)
                                .clickable(enabled = room.canPost) { selectedIds = if (room.id in selectedIds) selectedIds - room.id else selectedIds + room.id }
                                .padding(start = WZ.Space.space5, end = WZ.Space.space2, top = WZ.Space.space2, bottom = WZ.Space.space2),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(Modifier.alpha(if (room.canPost) 1f else WZ.Opacity.disabled)) {
                                Avatar(room.displayName, room.avatarUrl, WZ.SizeAvatar.sm, initial = !room.isDirect, id = room.avatarId)
                            }
                            Spacer(Modifier.width(WZ.Space.space5))
                            RoomTargetName(room, Modifier.weight(1f), wizardFont(WZ.FontSize.lg))
                            Checkbox(
                                room in selected,
                                onCheckedChange = null,
                                Modifier.alpha(if (room.canPost) 1f else WZ.Opacity.disabled),
                                colors = CheckboxDefaults.colors(checkedColor = theme.accent, uncheckedColor = theme.textMuted),
                            )
                        }
                    }
                }
            }
        }
        Box(Modifier.navigationBarsPadding())
    }
}

@Composable
private fun ShareTile(item: ShareItem, onRemove: (() -> Unit)?) {
    Box {
        Box(
            Modifier.size(WZ.SizeAvatar.xl).clip(RoundedCornerShape(WZ.Radius.lg)).background(theme.bgInput),
            contentAlignment = Alignment.Center,
        ) {
            if (item.preview != null) {
                Image(item.preview.asImageBitmap(), null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
            } else {
                Column(Modifier.padding(WZ.Space.space3), horizontalAlignment = Alignment.CenterHorizontally) {
                    PhIcon("file", size = WZ.SizeIcon.lg, tint = theme.textMuted)
                    Text(
                        item.shared.name,
                        style = wizardFont(WZ.FontSize.xs),
                        color = theme.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                }
            }
            if (item.shared.mimetype.startsWith("video/")) {
                Box(Modifier.clip(CircleShape).background(Color.Black.copy(alpha = 0.5f)).padding(WZ.Space.space3)) {
                    PhIcon("play", PhWeight.fill, tint = Color.White)
                }
            }
        }
        if (onRemove != null) {
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .offset(x = WZ.Space.space3, y = -WZ.Space.space3)
                    .size(WZ.Space.space8)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.6f))
                    .clickable(onClick = onRemove),
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("x", PhWeight.bold, size = WZ.SizeIcon.xs, tint = Color.White, contentDescription = tr("common.remove"))
            }
        }
    }
}
