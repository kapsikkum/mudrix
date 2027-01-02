package chat.mudrix.android.ui.composer

import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.ui.semantics.Role
import chat.mudrix.android.matrix.GalleryTags
import chat.mudrix.android.ui.touchTarget
import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.content.MediaType
import androidx.compose.foundation.content.consume
import androidx.compose.foundation.content.contentReceiver
import androidx.compose.foundation.content.hasMediaType
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.magnifier
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.OutputTransformation
import androidx.compose.foundation.text.input.TextFieldBuffer
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.Text
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.File
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.Emoticons
import chat.mudrix.android.matrix.RecentEmoji
import chat.mudrix.android.matrix.RoomMention
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.matrix.Emoji
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.media.FileSize
import chat.mudrix.android.media.GifLink
import chat.mudrix.android.media.ImagePrep
import chat.mudrix.android.media.VideoCompressor
import chat.mudrix.android.media.VideoMeta
import chat.mudrix.android.media.VideoPlan
import chat.mudrix.android.media.VideoQuality
import chat.mudrix.android.matrix.OutgoingFile
import chat.mudrix.android.matrix.PacksStore
import chat.mudrix.android.ui.people.RoomPacksSheet
import chat.mudrix.android.matrix.ScheduledMessages
import chat.mudrix.android.matrix.TimelineModel
import chat.mudrix.android.matrix.UploadState
import chat.mudrix.android.matrix.UploadStatus
import chat.mudrix.android.matrix.canPreupload
import chat.mudrix.android.matrix.displayName
import chat.mudrix.android.matrix.emoticons
import chat.mudrix.android.matrix.imageWillProcess
import chat.mudrix.android.matrix.readableError
import chat.mudrix.android.matrix.text
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.integrations.IntegrationMatching
import chat.mudrix.android.integrations.IntegrationStore
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.theme.nameColor
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.room.AudioPlayback
import chat.mudrix.android.ui.room.EmojiText
import chat.mudrix.android.ui.room.LinkPreviewCard
import chat.mudrix.android.ui.room.LinkPreviewLoader
import chat.mudrix.android.ui.room.LinkPreviewPick
import chat.mudrix.android.ui.room.MentionColors
import chat.mudrix.android.ui.room.MessageText
import chat.mudrix.android.ui.room.RoomLinks
import chat.mudrix.android.ui.room.ScheduleSheet
import chat.mudrix.android.ui.room.WaveformView
import chat.mudrix.android.ui.tr
import chat.mudrix.core.LinkPreviewChoice
import chat.mudrix.core.Member
import chat.mudrix.core.Mentions
import chat.mudrix.core.PackImage
import chat.mudrix.core.RichBlock
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.WithToasts

/** A file waiting in the composer's tray until the message is sent */
class PendingAttachment(val file: File, val thumbnail: Bitmap?, val isVideo: Boolean, val mime: String, val id: Long = nextId++) {
    /** Length, size and bitrate of a video, once read; the size choices need them */
    var meta by mutableStateOf<VideoMeta?>(null)

    /** What the user picked for this video; null leaves it to the settings */
    var pick by mutableStateOf<VideoQuality?>(null)

    private companion object {
        var nextId = 0L
    }
}

internal sealed interface Suggestion {
    data class MemberItem(val member: Member) : Suggestion
    data class RoomMentionItem(val label: String) : Suggestion
    data class RoomItem(val id: String, val name: String, val avatarUrl: String?, val detail: String?, val link: String) : Suggestion
    data class EmojiItem(val emoji: Emoji) : Suggestion
    data class Custom(val image: PackImage) : Suggestion
    data class Command(val name: String, val description: String) : Suggestion
}

/** The soft keyboard's settled height by screen width (portrait and landscape differ); the docked picker takes its place */
private val keyboardHeights = mutableStateMapOf<Int, Dp>()

/**
 * The message bar under the timeline: draft (saved per room), mention, emoji and command
 * suggestions, reply/edit banners, attachments, formatting, voice messages, stickers and GIFs.
 */
@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class, FlowPreview::class, ExperimentalMaterial3Api::class)
@Composable
fun ComposerView(
    timeline: TimelineModel,
    room: RoomSummary,
    replyTo: ChatEntry?,
    onReplyToChange: (ChatEntry?) -> Unit,
    editing: ChatEntry?,
    onEditingChange: (ChatEntry?) -> Unit,
    onTyping: (Boolean) -> Unit,
    threadRoot: String? = null,
    overlay: ComposerOverlay? = null,
) {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val focusManager = LocalFocusManager.current
    val focusRequester = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val density = LocalDensity.current
    val configuration = LocalConfiguration.current

    val draft = rememberTextFieldState()
    val attachments = remember { mutableStateListOf<PendingAttachment>() }
    val packStore = remember { PacksStore() }
    val usedEmotes = remember { mutableStateMapOf<String, PackImage>() }
    val mentions = remember { HashMap<String, String>() }
    val roomLinks = remember { HashMap<String, String>() }
    var members by remember { mutableStateOf(listOf<Member>()) }
    var pickerTab by remember { mutableStateOf<MediaPickerTab?>(null) }
    // Searching needs the keyboard, so the picker then also opens full height in a sheet above it
    var pickerSearching by remember { mutableStateOf(false) }
    var showPacks by remember { mutableStateOf(false) }
    // The "+" button's actions, docked in the keyboard's place like the picker
    var attachOpen by remember { mutableStateOf(false) }
    var clipboardHasImages by remember { mutableStateOf(false) }
    var showPoll by remember { mutableStateOf(false) }
    var showLocation by remember { mutableStateOf(false) }
    var showSchedule by remember { mutableStateOf(false) }
    var confirmingLeave by remember { mutableStateOf(false) }
    val recorder = remember { VoiceRecorder(context.applicationContext, scope) }
    var focused by remember { mutableStateOf(false) }
    // The formatting bar stays open, picked from the + menu (it also shows while text is selected)
    var formatting by remember { mutableStateOf(false) }
    var preparing by remember { mutableIntStateOf(0) }
    // Set while the keyboard comes back in the picker's place, so the composer does not jump
    var holdingDock by remember { mutableStateOf(false) }
    // The panel the keyboard is coming up over: it stays drawn underneath until the keyboard covers it
    var coveredTab by remember { mutableStateOf<MediaPickerTab?>(null) }
    var attachCovered by remember { mutableStateOf(false) }
    val pickerOpen = pickerTab != null
    val docked = pickerOpen || attachOpen || holdingDock
    val pickerHeight = ComposerDock.panelHeight(keyboardHeights[configuration.screenWidthDp], configuration.screenHeightDp.dp) +
        WZ.Space.space4 - WZ.Space.space3

    val text = draft.text.toString()
    val trimmed = text.trim()
    // Installed integrations: commands, "+" menu entries and API actions (nothing is sent without a confirmation)
    val integrations = IntegrationStore.get(context)
    val integrationCommands = remember(integrations.installed, integrations.grants, integrations.settings) {
        IntegrationMatching.commands(integrations.installed, integrations.grants, SlashCommand.builtinNames, integrations.settings)
    }
    val integrationInserts = remember(integrations.installed, integrations.grants, integrations.settings) {
        IntegrationMatching.composerActions(integrations.installed, integrations.grants, integrations.settings)
    }
    val integrationApis = remember(integrations.installed, integrations.grants, integrations.settings) {
        IntegrationMatching.apiActions(integrations.installed, integrations.grants, integrations.settings)
    }
    var apiRequest by remember { mutableStateOf<ApiRequest?>(null) }
    val uploadPrefs = prefs.videoUploadPrefs()
    val canSend = (trimmed.isNotEmpty() || attachments.isNotEmpty() || editing?.hasEditableCaption == true) && preparing == 0
    val isRecording = recorder.state == VoiceRecorder.State.recording ||
        recorder.state == VoiceRecorder.State.paused ||
        recorder.state == VoiceRecorder.State.recorded
    val hasSelection = !draft.selection.collapsed
    val draftKey = DraftStore.key(room.id, threadRoot)

    // The first link's preview is attached to the message (MSC4095) where the setting allows it
    val attachesLinkPreviews = editing == null && LinkPreviewPick.attaches(prefs.linkPreviews, room.isEncrypted)
    val typedLink = if (attachesLinkPreviews && attachments.isEmpty()) MessageText.firstTypedLink(text) else null
    var shownLink by remember { mutableStateOf<String?>(null) }
    var removedLink by remember { mutableStateOf<String?>(null) }
    val linkPreviewLoader = remember(timeline) { LinkPreviewLoader(timeline.client) }
    LaunchedEffect(typedLink) {
        if (typedLink != null) delay(600)
        shownLink = typedLink
    }

    val currentEditing by rememberUpdatedState(editing)
    val currentOnTyping by rememberUpdatedState(onTyping)
    val currentReplyTo by rememberUpdatedState(replyTo)

    fun focus(on: Boolean) {
        if (on) runCatching { focusRequester.requestFocus() } else focusManager.clearFocus()
    }

    // Leaving the room takes the keyboard with it (#420, after WizardChat's a01945120): this
    // composer only lives in a room, so its disposal — back, a tab switch, another room
    // replacing this one — is the room exit. Nothing here autofocuses on the way back in.
    DisposableEffect(Unit) {
        onDispose {
            keyboard?.hide()
            focusManager.clearFocus()
            // A recording that is still running belongs to this composer: stop it and take its file
            recorder.dispose()
            DraftStore.flush()
        }
    }

    /** The picker takes the keyboard's place, so the keyboard goes away first */
    fun openPicker(tab: MediaPickerTab) {
        keyboard?.hide()
        focusManager.clearFocus()
        attachOpen = false
        pickerTab = tab
    }

    /** The attachment panel takes the keyboard's place too */
    fun openAttach() {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboardHasImages = clipboard.primaryClipDescription?.hasMimeType("image/*") == true
        keyboard?.hide()
        focusManager.clearFocus()
        pickerTab = null
        attachOpen = true
    }

    /** Closes the picker or attachment panel; when the keyboard comes back, the panel stays drawn under it until it has */
    fun closePicker(showKeyboard: Boolean) {
        if (pickerTab == null && !attachOpen) return
        if (showKeyboard) {
            coveredTab = pickerTab
            attachCovered = attachOpen
            holdingDock = true
        }
        pickerTab = null
        attachOpen = false
        if (showKeyboard) focus(true)
    }

    BackHandler(enabled = pickerOpen || attachOpen) { closePicker(showKeyboard = false) }
    LaunchedEffect(pickerOpen) { if (!pickerOpen) pickerSearching = false }

    fun setDraft(value: String) = draft.setTextAndPlaceCursorAtEnd(value)

    /** Uploads an attachment in the background when its bytes are final, like the web composer; cancels one that no longer applies */
    fun startPreupload(attachment: PendingAttachment) {
        val limit = session.uploadLimit
        val prep = ImagePrep.Options(prefs.photoStripMetadata, prefs.photoUploadSize.maxSide)
            .takeIf { it.stripMetadata || it.maxSide != null }
        val target = if (attachment.isVideo && VideoCompressor.isSupported) {
            val quality = attachment.pick ?: VideoPlan.defaultQuality(uploadPrefs, attachment.file.length(), limit, true)
            VideoPlan.qualityTarget(quality, uploadPrefs, limit)
        } else {
            null
        }
        val allowed = canPreupload(
            size = attachment.file.length(),
            maxUploadBytes = limit,
            videoTarget = if (attachment.isVideo) target else null,
            imageWillProcess = imageWillProcess(attachment.mime, prep),
        )
        if (allowed) {
            timeline.preupload(attachment.id, Uri.fromFile(attachment.file))
        } else {
            timeline.cancelPreupload(attachment.id)
        }
    }

    fun addUri(uri: Uri, keepName: Boolean) {
        preparing += 1
        scope.launch {
            try {
                val resolver = context.contentResolver
                val mime = resolver.getType(uri)
                val data = withContext(Dispatchers.IO) { runCatching { resolver.openInputStream(uri)?.use { it.readBytes() } }.getOrNull() }
                    ?: return@launch
                val isImage = mime?.startsWith("image/") == true
                val isVideo = mime?.startsWith("video/") == true
                val ext = mime?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
                    ?: if (isImage) "jpg" else "bin"
                val original = if (keepName) displayName(context, uri) else null
                val name = original ?: "${if (isVideo) "video" else if (isImage) "image" else "file"}-${System.currentTimeMillis()}.$ext"
                val file = MediaMetadata.temporaryCopy(data, name)
                val attachment = PendingAttachment(file, if (isImage) thumbnail(data) else null, isVideo, mime ?: "application/octet-stream")
                attachments.add(attachment)
                startPreupload(attachment)
                if (isVideo) {
                    scope.launch {
                        val video = MediaMetadata.video(Uri.fromFile(file))
                        val size = video.size
                        val duration = video.duration
                        if (size != null && duration != null && duration > 0) {
                            attachment.meta = VideoMeta(duration, size.first, size.second, file.length() * 8.0 / duration)
                        }
                    }
                }
            } finally {
                preparing = maxOf(preparing - 1, 0)
            }
        }
    }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(10)) { uris ->
        uris.forEach { addUri(it, keepName = false) }
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        uris.forEach { addUri(it, keepName = true) }
    }
    var cameraUri by remember { mutableStateOf<Uri?>(null) }
    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        val uri = cameraUri
        if (saved && uri != null) addUri(uri, keepName = false)
    }
    fun launchCamera() {
        // The FileProvider only exposes cache/share (and cache/media): keep the capture there, not at the cache root
        val folder = File(context.cacheDir, "share").apply { mkdirs() }
        val file = File(folder, "camera-${System.currentTimeMillis()}.jpg")
        val uri = androidx.core.content.FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        cameraUri = uri
        takePicture.launch(uri)
    }
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera()
    }
    val micPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) recorder.start() else recorder.state = VoiceRecorder.State.denied
    }

    fun startRecording() {
        pickerTab = null
        attachOpen = false
        recorder.state = VoiceRecorder.State.requesting
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            recorder.start()
        } else {
            micPermission.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    fun pasteImages() {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = clipboard.primaryClip ?: return
        for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let { addUri(it, keepName = false) }
    }

    // "(@name" still mentions, like the web
    fun tokenOf(value: String) = value.split(" ").lastOrNull()?.takeIf { it.isNotEmpty() && !it.contains("\n") }
        ?.let { if (it.startsWith("(@")) it.drop(1) else it }
    val currentToken = tokenOf(text)
    val suggestions: List<Suggestion> = when {
        text.startsWith("/") && !text.contains(" ") -> {
            val query = text.drop(1).lowercase()
            SlashCommand.all.filter { it.name.startsWith(query) }.map { Suggestion.Command(it.name, it.description) } +
                integrationCommands.filter { it.name.lowercase().startsWith(query) }
                    .map { Suggestion.Command(it.name, L10n.format("integrations.command.description", it.description, it.integrationName)) }
        }
        currentToken == null -> emptyList()
        currentToken.startsWith("@") -> {
            val query = currentToken.drop(1).lowercase()
            val roomMentions = if (room.isDirect || room.isInvite) emptyList() else RoomMention.options
                .filter { query.isEmpty() || it.drop(1).startsWith(query) }
                .take(if (query.isEmpty()) 1 else 3)
                .map { Suggestion.RoomMentionItem(it) }
            roomMentions + members.filter {
                (it.displayName ?: "").contains(query, ignoreCase = true) || it.userId.contains(query, ignoreCase = true)
            }.take(6).map { Suggestion.MemberItem(it) }
        }
        currentToken.startsWith("#") && !currentToken.drop(1).contains("#") -> {
            val query = currentToken.drop(1)
            val roomList = session.roomList
            val rooms = roomList?.joinedRooms.orEmpty()
                .filter { !it.isDirect && !it.isInvite && !it.isTombstoned }
                .map { Suggestion.RoomItem(it.id, it.displayName, it.avatarUrl, if (it.isSpace) tr("explore.typeSpace") else it.canonicalAlias, RoomLinks.link(it)) }
            val spaces = roomList?.allSpaces.orEmpty()
                .filter { space -> rooms.none { it.link.contains(space.id) } }
                .map { Suggestion.RoomItem(it.id, it.name, it.avatarUrl, tr("explore.typeSpace"), RoomLinks.link(it)) }
            (rooms + spaces)
                .filter { it.name.contains(query, ignoreCase = true) || it.detail?.contains(query, ignoreCase = true) == true }
                .sortedByDescending { it.name.startsWith(query, ignoreCase = true) }
                .take(6)
        }
        currentToken.startsWith(":") && currentToken.length >= 2 && !currentToken.drop(1).contains(":") -> {
            val query = currentToken.drop(1).lowercase()
            val uses = RecentEmoji.shared.entries.groupBy { it.url ?: it.emoji }.mapValues { (_, list) -> list.maxOf { it.total ?: 0L } }
            val custom = packStore.packs.flatMap { pack -> pack.images.filter { it.emoticon && shortcodeMatches(it.shortcode, query) } }
                .rankedFor(query, { it.shortcode }, { uses[it.url] ?: 0L })
                .take(4).map { Suggestion.Custom(it) }
            val emoji = Emoji.all.filter { it.hasKey(query) }
                .rankedFor(query, { it.s.firstOrNull() ?: it.label }, { uses[it.e] ?: 0L })
                .take(6).map { Suggestion.EmojiItem(it) }
            custom + emoji
        }
        else -> emptyList()
    }

    fun apply(suggestion: Suggestion) {
        if (suggestion is Suggestion.Command) {
            setDraft("/${suggestion.name} ")
            return
        }
        val current = draft.text.toString()
        val token = tokenOf(current) ?: return
        val base = current.dropLast(token.length)
        when (suggestion) {
            is Suggestion.MemberItem -> {
                val name = suggestion.member.displayName?.let { "@$it" } ?: suggestion.member.userId
                mentions[name] = suggestion.member.userId
                setDraft("$base$name ")
            }
            is Suggestion.RoomMentionItem -> setDraft("$base${suggestion.label} ")
            is Suggestion.RoomItem -> {
                val label = "#${suggestion.name}"
                roomLinks[label] = suggestion.link
                setDraft("$base$label ")
            }
            is Suggestion.EmojiItem -> {
                RecentEmoji.shared.use(suggestion.emoji.e, Emoji.labelOf(suggestion.emoji.e))
                setDraft("$base${suggestion.emoji.e} ")
            }
            is Suggestion.Custom -> {
                RecentEmoji.shared.use(":${suggestion.image.shortcode}:", suggestion.image.shortcode, suggestion.image.url)
                usedEmotes[suggestion.image.shortcode] = suggestion.image
                setDraft("$base${markedEmote(suggestion.image.shortcode)} ")
            }
            is Suggestion.Command -> Unit
        }
    }

    // In a room screen the suggestions float over the timeline instead of pushing the composer up
    if (overlay != null) {
        SideEffect {
            overlay.suggestions = suggestions
            overlay.onPick = ::apply
        }
        DisposableEffect(overlay) { onDispose { overlay.suggestions = emptyList() } }
    }

    fun wrap(open: String, close: String, block: Boolean) {
        val selection = draft.selection
        val selected = text.substring(selection.min, selection.max)
        var before = text.substring(0, selection.min)
        if (block && before.isNotEmpty() && !before.endsWith("\n")) before += "\n"
        val after = text.substring(selection.max)
        val result = before + open + selected + close + after
        val cursor = before.length + open.length + selected.length + if (selected.isEmpty()) 0 else close.length
        draft.edit {
            replace(0, length, result)
            this.selection = TextRange(cursor)
        }
    }

    /** Puts plain text at the cursor (an integration's insert); it is never sent on its own */
    fun insertAtCursor(insert: String) {
        val selection = draft.selection
        draft.edit {
            replace(selection.min, selection.max, insert)
            this.selection = TextRange(selection.min + insert.length)
        }
    }

    /** Prefixes each selected line, prefix getting its 1-based number */
    fun prefixLines(prefix: (Int) -> String) {
        val selection = draft.selection
        val lineStart = if (selection.min == 0) 0 else text.lastIndexOf('\n', selection.min - 1) + 1
        val lineEnd = text.indexOf('\n', selection.max).let { if (it < 0) text.length else it }
        val replaced = text.substring(lineStart, lineEnd).split("\n")
            .mapIndexed { index, line -> prefix(index + 1) + line }
            .joinToString("\n")
        draft.edit {
            replace(lineStart, lineEnd, replaced)
            this.selection = TextRange(lineStart + replaced.length)
        }
    }

    suspend fun send(message: String, reply: String?) {
        val message = if (prefs.emoticonsToEmoji) Emoticons.replaceInMessage(message) else message
        val links = roomLinks.filterKeys { message.contains(it) }.entries.sortedByDescending { it.key.length }
        val body = links.fold(message) { text, (label, link) -> text.replace(label, RoomLinks.target(link) ?: link) }
        val html = richHtml(body, usedEmotes, mentions, timeline.client, links.associate { (_, link) -> (RoomLinks.target(link) ?: link) to link })
        usedEmotes.clear()
        mentions.clear()
        roomLinks.clear()
        val linkPreview = MessageText.firstTypedLink(body)?.takeIf { attachesLinkPreviews }?.let { link ->
            if (link == removedLink) LinkPreviewChoice.Hide else LinkPreviewChoice.Attach(link)
        }
        removedLink = null
        timeline.send(body.withoutEmoteMarks(), html = html, replyTo = reply, linkPreview = linkPreview)
    }

    /** Has the homeserver send the draft after [delayMs] (send later); throws when it can't, leaving the draft alone */
    suspend fun scheduleSend(delayMs: Long) {
        val message = trimmed
        if (message.isEmpty()) throw IllegalStateException(L10n.format("composer.schedule.noDraft"))
        if (message.startsWith("/") && !message.startsWith("//")) throw IllegalStateException(L10n.format("composer.schedule.noCommands"))
        val prepared = if (prefs.emoticonsToEmoji) Emoticons.replaceInMessage(message) else message
        val links = roomLinks.filterKeys { prepared.contains(it) }.entries.sortedByDescending { it.key.length }
        val body = links.fold(prepared) { text, (label, link) -> text.replace(label, RoomLinks.target(link) ?: link) }
        val html = richHtml(body, usedEmotes, mentions, timeline.client, links.associate { (_, link) -> (RoomLinks.target(link) ?: link) to link })
            ?: runCatching { timeline.client.markdownToHtml(body.withoutEmoteMarks()) }.getOrNull()
        val mentioned = mentions.filterKeys { body.contains(it) }.values.toList()
        val content = ScheduledMessages.content(body.withoutEmoteMarks(), html, mentioned, replyTo?.eventId, threadRoot)
        timeline.client.sendDelayedEvent(room.id, "m.room.message", content, delayMs, null)
        usedEmotes.clear()
        mentions.clear()
        roomLinks.clear()
        setDraft("")
        onReplyToChange(null)
    }

    fun sentSomething() {
        onReplyToChange(null)
        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
        focus(false)
    }

    suspend fun sendSticker(sticker: PackImage) {
        val reply = currentReplyTo?.eventId
        val source = JsonObject(mapOf("url" to JsonPrimitive(sticker.url)))
        val info = runCatching { timeline.client.media(source) }.getOrNull()?.let { data ->
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
            if (bounds.outWidth <= 0) return@let null
            val isGif = data.startsWith(0x47, 0x49, 0x46)
            buildJsonObject {
                put("w", bounds.outWidth)
                put("h", bounds.outHeight)
                put("size", data.size)
                put("mimetype", if (isGif) "image/gif" else if (data.startsWith(0x89, 0x50)) "image/png" else "image/webp")
                if (isAnimatedImage(data)) put("is_animated", true)
            }
        } ?: JsonObject(emptyMap())
        timeline.sendSticker(sticker.url, sticker.text, info, reply)
        sentSomething()
    }

    suspend fun sendGif(gif: GiphyGif, replyToId: String? = currentReplyTo?.eventId) {
        // A favourite saved from a message is on the homeserver already, and goes out as it is
        val stored = gif.url.takeIf { it.startsWith("mxc://") }
        val data = if (stored != null) {
            // The web also stars encrypted ones, which can't be read from their address alone
            runCatching { timeline.client.media(buildJsonObject { put("url", stored) }) }.getOrNull()
                ?.takeIf(chat.mudrix.android.media.GifApi::isGif)
        } else {
            download(gif.url)
        }
        // A KLIPY download is only trusted when it is on klipy.com, small enough and really a GIF
        val trusted = gif.provider != chat.mudrix.android.media.GifItem.KLIPY ||
            (chat.mudrix.android.media.GifApi.isAllowedKlipyUrl(gif.url) &&
                data != null &&
                data.size <= chat.mudrix.android.media.GifApi.KLIPY_MAX_BYTES &&
                chat.mudrix.android.media.GifApi.isGif(data))
        if (data == null || !trusted) {
            timeline.sendError = L10n.format("composer.gifSendFailed")
            return
        }
        val mxc = stored ?: runCatching { timeline.client.uploadMedia(data, "image/gif") }.getOrNull()
        if (mxc == null) {
            timeline.sendError = L10n.format("composer.gifSendFailed")
            return
        }
        // A favourite is only its URL, so its size comes from the file
        val (width, height) = chat.mudrix.android.media.GifApi.gifSize(data) ?: (gif.width to gif.height)
        val info = buildJsonObject {
            put("mimetype", "image/gif")
            put("w", width)
            put("h", height)
            put("size", data.size)
        }
        timeline.sendSticker(mxc, gif.title.ifEmpty { "GIF" }, info, replyToId)
        sentSomething()
    }

    suspend fun submit() {
        val message = trimmed
        val reply = replyTo?.eventId
        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
        // The keyboard stays up so you can keep typing

        editing?.let { entry ->
            onEditingChange(null)
            setDraft("")
            // Sent as HTML too, so custom emoji and mention links survive the edit
            val html = richHtml(message, usedEmotes, mentions, timeline.client)
            val mentioned = mentions.filterKeys { message.contains(it) }.values.filter { it != session.userId }.toSet().sorted()
            val edited = Mentions(mentioned, if (RoomMention.isIn(message)) true else null)
            usedEmotes.clear()
            mentions.clear()
            timeline.edit(entry, message.withoutEmoteMarks(), html, edited)
            return
        }

        if (attachments.isNotEmpty()) {
            val pending = attachments.toList()
            attachments.clear()
            setDraft("")
            onReplyToChange(null)
            val limit = session.uploadLimit
            val videoTargets = pending.mapNotNull { attachment ->
                if (!attachment.isVideo || !VideoCompressor.isSupported) return@mapNotNull null
                val quality = attachment.pick ?: VideoPlan.defaultQuality(uploadPrefs, attachment.file.length(), limit, true)
                VideoPlan.qualityTarget(quality, uploadPrefs, limit)?.let { Uri.fromFile(attachment.file) to it }
            }.toMap()
            val image = ImagePrep.Options(prefs.photoStripMetadata, prefs.photoUploadSize.maxSide).takeIf { it.stripMetadata || it.maxSide != null }
            timeline.sendFiles(
                pending.map { OutgoingFile(Uri.fromFile(it.file), it.thumbnail, it.id) },
                caption = message.withoutEmoteMarks().ifEmpty { null },
                replyTo = reply,
                prep = TimelineModel.SendPrep(image, videoTargets, session.knownUploadLimit),
                asGallery = prefs.sendAsGallery,
            )
            return
        }

        setDraft("")
        onReplyToChange(null)
        if (message.startsWith("/") && !message.startsWith("//")) {
            val command = message.withoutEmoteMarks()
            val typed = command.drop(1).takeWhile { !it.isWhitespace() }.lowercase()
            val args = command.drop(1 + typed.length).trim(' ', '\t')
            val custom = integrationCommands.firstOrNull { it.name.lowercase() == typed }
            if (custom != null) {
                if (custom.api != null) {
                    apiRequest = ApiRequest(custom.integrationId, custom.api, room.id, args, args)
                } else {
                    // Replaces the draft; the person decides whether to send it
                    setDraft(IntegrationMatching.renderInsert(custom.insert.orEmpty(), room.id, args, custom.settings))
                }
                return
            }
            val result = SlashCommand.run(command, timeline, session, reply)
            if (result != null) {
                when (result) {
                    SlashCommand.Result.unknown -> send(message, reply)
                    SlashCommand.Result.confirmLeave -> confirmingLeave = true
                    SlashCommand.Result.handled -> {}
                }
                return
            }
        }
        // A message that is only a GIPHY or KLIPY link goes out as the GIF itself (once the person agreed to contact
        // the GIF services); when it cannot be fetched the link is sent as ordinary text
        val gifLink = if (composerDefaults.getBoolean("gifConsent", false)) GifLink.parse(message) else null
        if (gifLink != null) {
            val gif = gifFromLink(gifLink)
            if (gif != null) {
                sendGif(gif, reply)
                return
            }
        }
        send(if (message.startsWith("//")) message.drop(1) else message, reply)
    }

    fun insertEmoji(emoji: String, image: PackImage?) {
        if (image != null) usedEmotes[image.shortcode] = image
        setDraft(draft.text.toString() + if (image != null) markedEmote(image.shortcode) else emoji)
    }

    /** The picker's backspace: removes the last character, or the whole custom emoji picked last */
    fun deleteBackward() {
        val current = draft.text.toString()
        if (current.isEmpty()) return
        val emote = Regex(Regex.escape(EMOTE_MARK) + ":[^:\\s]+:$").find(current)
        val cut = emote?.range?.first ?: android.icu.text.BreakIterator.getCharacterInstance().run {
            setText(current)
            preceding(current.length).coerceAtLeast(0)
        }
        setDraft(current.substring(0, cut))
    }

    LaunchedEffect(room.id) { packStore.load(session, room.id) }
    LaunchedEffect(room.id) { members = timeline.members() }
    LaunchedEffect(room.id) {
        if (draft.text.isEmpty() && currentEditing == null) DraftStore.get(session.userId, draftKey)?.let { setDraft(it) }
        snapshotFlow { draft.text.toString() }.collect { value ->
            currentOnTyping(value.isNotEmpty())
            if (currentEditing == null) DraftStore.set(session.userId, draftKey, value)
        }
    }
    LaunchedEffect(editing?.id) {
        val entry = editing ?: return@LaunchedEffect
        val text = entry.editableText ?: return@LaunchedEffect
        // The message's custom emoji and mentions stay what they were, not plain text
        val emotes = emotesIn(entry.rich.orEmpty())
        usedEmotes.clear()
        usedEmotes.putAll(emotes)
        mentions.clear()
        entry.mentions.forEach { mentions.putIfAbsent(it.label, it.userId) }
        setDraft(emotes.keys.fold(text) { draft, code -> draft.replace(":$code:", markedEmote(code)) })
        focus(true)
    }
    LaunchedEffect(replyTo?.id) { if (replyTo != null) focus(true) }
    LaunchedEffect(focused) { if (focused) closePicker(showKeyboard = true) }
    val imeInsets = WindowInsets.ime
    val imeTarget = WindowInsets.imeAnimationTarget
    val navInsets = WindowInsets.navigationBars
    LaunchedEffect(configuration.screenWidthDp) {
        // Only a keyboard resting fully open counts: while it closes, a stalled frame would otherwise be
        // remembered as its height and the docked panel would open too short to show anything
        snapshotFlow {
            ComposerDock.settledKeyboard(imeInsets.getBottom(density), imeTarget.getBottom(density), navInsets.getBottom(density))
        }
            .distinctUntilChanged()
            .debounce(160)
            .collect { px -> if (px > 0) keyboardHeights[configuration.screenWidthDp] = with(density) { px.toDp() } }
    }
    LaunchedEffect(holdingDock) {
        if (holdingDock) {
            // Until the keyboard has finished coming up over the panel, so neither the composer nor the
            // timeline moves while they swap
            withTimeoutOrNull(600) {
                snapshotFlow {
                    ComposerDock.settledKeyboard(imeInsets.getBottom(density), imeTarget.getBottom(density), navInsets.getBottom(density))
                }.first { it > 0 }
            }
            holdingDock = false
            coveredTab = null
            attachCovered = false
        }
    }
    LaunchedEffect(timeline.sendError) {
        if (timeline.sendError != null) {
            delay(5000)
            timeline.sendError = null
        }
    }

    /** The attachment panel's actions; each closes the panel once it has run */
    val attachItems = if (!attachOpen && !attachCovered) emptyList() else buildList {
        add(MenuItem(tr("composer.photosVideos"), "images") {
            photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        })
        if (context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            add(MenuItem(tr("composer.camera"), "camera") {
                val granted = androidx.core.content.ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                    PackageManager.PERMISSION_GRANTED
                if (granted) launchCamera() else cameraPermission.launch(Manifest.permission.CAMERA)
            })
        }
        add(MenuItem(tr("composer.file"), "file") { filePicker.launch(arrayOf("*/*")) })
        if (clipboardHasImages) add(MenuItem(tr("composer.pasteImage"), "clipboard-text") { pasteImages() })
        add(MenuItem(tr("composer.formatting.toolbar"), "text-aa", divider = true) {
            formatting = !formatting
            if (formatting) closePicker(showKeyboard = true)
        })
        add(MenuItem(tr("composer.poll.create"), "chart-bar-horizontal") { showPoll = true })
        add(MenuItem(tr("composer.location.share"), "map-pin") { showLocation = true })
        add(MenuItem(tr("composer.voice.record"), "microphone") { startRecording() })
        add(MenuItem(tr("composer.schedule.menu").trimEnd('.', '…'), "alarm") { showSchedule = true })
        integrationInserts.forEachIndexed { index, entry ->
            val icon = when (entry.action.icon) { "send" -> "paper-plane-right"; "download" -> "download-simple"; "link" -> "link"; else -> "plus" }
            add(MenuItem(tr("integrations.composer.actionLabel", entry.action.label, entry.integrationName), icon, divider = index == 0) {
                insertAtCursor(IntegrationMatching.renderInsert(entry.action.insert, room.id, "", entry.settings))
            })
        }
        integrationApis.forEachIndexed { index, entry ->
            add(MenuItem(tr("integrations.composer.actionLabel", entry.action.label, entry.integrationName), "paper-plane-right", divider = index == 0 && integrationInserts.isEmpty()) {
                apiRequest = ApiRequest(entry.integrationId, entry.action.id, room.id, text, "")
            })
        }
    }.map { entry ->
        entry.copy(onClick = {
            entry.onClick()
            attachOpen = false
        })
    }

    // While docked, the picker fills the keyboard's space, so the composer drops its keyboard/gesture-bar inset
    Column(
        Modifier
            .fillMaxWidth()
            .then(if (docked) Modifier else Modifier.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)))
            .padding(horizontal = WZ.Space.space5)
            .padding(top = WZ.Space.space2, bottom = if (docked) 0.dp else WZ.Space.space4)
            .animateContentSize(tween(WZ.MotionDuration.slow), alignment = Alignment.BottomStart),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        if (overlay == null && suggestions.isNotEmpty()) SuggestionList(suggestions, room, ::apply)
        if (timeline.loadFailed) {
            Notice(tr("timeline.loadFailed"), tr("common.retry")) { scope.launch { timeline.paginateBackwards(manual = true) } }
        }
        timeline.sendError?.let { error ->
            Notice(error, modifier = Modifier.clickable { timeline.sendError = null })
        }
        if (recorder.state == VoiceRecorder.State.denied || recorder.state == VoiceRecorder.State.failed) {
            val dismiss = Modifier.clickable { recorder.state = VoiceRecorder.State.idle }
            if (recorder.state == VoiceRecorder.State.denied) {
                Notice(tr("composer.voice.micPermission"), tr("common.settings"), dismiss) {
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
                    )
                }
            } else {
                Notice(tr("composer.voice.failed"), modifier = dismiss)
            }
            LaunchedEffect(recorder.state) {
                delay(5000)
                recorder.state = VoiceRecorder.State.idle
            }
        }
        if (isRecording) {
            VoiceRow(recorder) {
                recorder.take()?.let { recording ->
                    val reply = replyTo?.eventId
                    sentSomething()
                    scope.launch { timeline.sendVoiceMessage(recording.file, recording.duration, recording.waveform, reply) }
                }
            }
        } else {
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                if (editing == null) {
                    Bubble(if (attachOpen) "x" else "plus", if (attachOpen) tr("common.close") else tr("composer.attach")) {
                        if (attachOpen) closePicker(showKeyboard = false) else openAttach()
                    }
                }
                Column(Modifier.weight(1f).floatingGlass(RoundedCornerShape(COMPOSER_HEIGHT / 2), theme.bgTertiary)) {
                    replyTo?.let { entry ->
                        ContextBar("arrow-bend-up-left", entry.senderName, entry.summary, entry.rich?.emoticons().orEmpty(), entry.senderName to nameColor(entry.colorId)) {
                            onReplyToChange(null)
                        }
                    }
                    editing?.let { entry ->
                        ContextBar("pencil-simple", tr("timeline.editing"), entry.summary, entry.rich?.emoticons().orEmpty()) {
                            onEditingChange(null)
                            setDraft("")
                        }
                    }
                    shownLink?.takeIf { it == typedLink && it != removedLink }?.let { link ->
                        Box(Modifier.padding(horizontal = WZ.Space.space2).padding(top = WZ.Space.space2)) {
                            LinkPreviewCard(LinkPreviewPick.Fetch(link), linkPreviewLoader) { removedLink = link }
                        }
                    }
                    if (attachments.isNotEmpty() || preparing > 0) {
                        AttachmentTray(
                            attachments = attachments,
                            preparing = preparing,
                            uploadPrefs = uploadPrefs,
                            uploadLimit = session.uploadLimit,
                            uploads = timeline.uploadStates,
                            onRemove = { attachment ->
                                timeline.cancelPreupload(attachment.id)
                                attachments.removeAll { it.id == attachment.id }
                            },
                            onRetry = { attachment -> timeline.retryPreupload(attachment.id) },
                            onQualityChange = ::startPreupload,
                        )
                        if (attachments.count { GalleryTags.isGalleryMedia(it.mime) } >= 2) {
                            SendAsGalleryRow(prefs.sendAsGallery) { prefs.sendAsGallery = it }
                        }
                    }
                    if (editing == null) PersonaChip(timeline.client, room.id, trimmed)
                    if (formatting || (focused && hasSelection)) {
                        FormatBar(
                            Modifier.padding(horizontal = WZ.Space.space4).padding(top = WZ.Space.space2),
                            selectionHasLines = text.substring(draft.selection.min, draft.selection.max).contains('\n'),
                            onWrap = ::wrap,
                            onPrefix = ::prefixLines,
                            onClose = if (formatting) ({ formatting = false }) else null,
                        )
                    }
                    InputField(
                        draft,
                        mentions = mentions,
                        emotes = usedEmotes,
                        ownUserId = session.userId,
                        placeholder = when {
                            editing != null -> tr("composer.editMessage")
                            threadRoot != null -> tr("timeline.replyInThread")
                            else -> L10n.format("composer.messageRoom", room.displayName)
                        },
                        modifier = Modifier
                            .focusRequester(focusRequester)
                            .onFocusChanged { focused = it.isFocused }
                            .contentReceiver { content ->
                                if (content.hasMediaType(MediaType.Text) && !content.hasMediaType(MediaType.Image)) {
                                    // A link pasted over selected text makes a Markdown link
                                    val clip = content.clipEntry.clipData
                                    val pasted = clip.takeIf { it.itemCount == 1 }?.getItemAt(0)?.text?.toString()
                                    return@contentReceiver if (pasted != null && linkSelection(draft, pasted)) null else content
                                }
                                content.consume { item ->
                                    val uri = item.uri ?: return@consume false
                                    addUri(uri, keepName = false)
                                    true
                                }
                            },
                    )
                }
                AnimatedContent(
                    canSend || editing != null,
                    transitionSpec = { (scaleIn() + fadeIn()) togetherWith (scaleOut() + fadeOut()) },
                    label = "send",
                ) { showSend ->
                    if (showSend) {
                        val label = if (editing == null) tr("composer.send") else tr("composer.saveEdit")
                        Box(
                            Modifier
                                .size(COMPOSER_HEIGHT)
                                .alpha(if (canSend) 1f else 0.5f)
                                .clip(CircleShape)
                                .background(theme.accent)
                                .combinedClickable(
                                    enabled = canSend,
                                    onLongClick = if (editing == null) ({
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                        showSchedule = true
                                    }) else null,
                                    onLongClickLabel = tr("composer.schedule.menu").trimEnd('.', '…'),
                                    onClick = { scope.launch { submit() } },
                                )
                                .semantics { contentDescription = label },
                            contentAlignment = Alignment.Center,
                        ) {
                            if (editing == null) {
                                PhIcon("paper-plane-right", PhWeight.fill, size = WZ.SizeIcon.md, tint = theme.textOnAccent)
                            } else {
                                PhIcon("check", PhWeight.bold, size = WZ.SizeIcon.md, tint = theme.textOnAccent)
                            }
                        }
                    } else if (pickerOpen) {
                        Bubble("keyboard", tr("common.close"), iconSize = WZ.Space.space7) { closePicker(showKeyboard = true) }
                    } else {
                        Bubble("smiley", tr("common.emoji"), iconSize = WZ.Space.space7) { openPicker(MediaPickerTab.emoji) }
                    }
                }
            }
        }
        @Composable
        fun picker(tab: MediaPickerTab, searching: Boolean, modifier: Modifier) = DockedMediaPicker(
            tab = tab,
            onTabChange = { pickerTab = it },
            store = packStore,
            onEmoji = ::insertEmoji,
            onSticker = { sticker -> scope.launch { sendSticker(sticker) } },
            // Runs in the composer's scope, so closing the search sheet mid-upload doesn't cancel the send
            onGif = { gif -> scope.launch { sendGif(gif) }.join() },
            onInsertLink = { link ->
                insertAtCursor(link)
                closePicker(showKeyboard = true)
            },
            onDismiss = { closePicker(showKeyboard = false) },
            onBackspace = ::deleteBackward,
            onManage = { showPacks = true },
            searching = searching,
            onSearchingChange = { pickerSearching = it },
            modifier = modifier,
        )
        // Searching needs the keyboard, so the picker opens full height and the keyboard covers its bottom
        if (pickerSearching) {
            pickerTab?.let { tab ->
                ModalBottomSheet(
                    onDismissRequest = { pickerSearching = false },
                    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                    containerColor = theme.bgSecondary,
                    contentColor = theme.textPrimary,
                    contentWindowInsets = { WindowInsets.statusBars },
                ) {
                    WithToasts { picker(tab, true, Modifier.fillMaxHeight()) }
                }
            }
        }
        if (docked) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(pickerHeight),
            ) {
                (pickerTab ?: coveredTab)?.let { tab ->
                    picker(tab, false, Modifier)
                }
                if (attachOpen || attachCovered) AttachPanel(attachItems)
            }
        }
    }
    if (showPacks) {
        RoomPacksSheet(room.id) {
            showPacks = false
            scope.launch { packStore.load(session, room.id) }
        }
    }
    apiRequest?.let { request ->
        ApiConfirmSheet(request, onDismiss = { apiRequest = null }, onInsertLink = { insertAtCursor(it) })
    }
    if (showPoll) {
        PollCreatorSheet(
            onSend = { question, answers, disclosed -> timeline.createPoll(question, answers, disclosed) },
            onDismiss = { showPoll = false },
        )
    }
    if (showSchedule) {
        ScheduleSheet(
            client = timeline.client,
            roomId = room.id,
            roomEncrypted = room.isEncrypted,
            draftPreview = trimmed,
            onSchedule = { delayMs -> scheduleSend(delayMs) },
            onDismiss = { showSchedule = false },
        )
    }
    if (showLocation) {
        LocationShareSheet(
            onSend = { lat, lon, note ->
                timeline.sendLocation(lat, lon, note, currentReplyTo?.eventId)
                onReplyToChange(null)
            },
            onDismiss = { showLocation = false },
        )
    }
    if (confirmingLeave) {
        ConfirmDialog(
            title = L10n.format("room.info.leaveConfirm", room.displayName),
            confirmLabel = tr("common.leave"),
            onConfirm = {
                confirmingLeave = false
                scope.launch {
                    runCatching { timeline.client.leave(room.id) }
                        .onFailure { timeline.sendError = readableError(it) }
                }
            },
            onDismiss = { confirmingLeave = false },
        )
    }
}

/**
 * HTML only when the message has custom emoji or mentions (otherwise the core turns the Markdown
 * into HTML); its Markdown is rendered first so formatting isn't lost.
 */
internal suspend fun richHtml(
    text: String,
    emotes: Map<String, PackImage>,
    mentions: Map<String, String>,
    client: MudrixClient,
    roomLinks: Map<String, String> = emptyMap(),
): String? {
    val usedEmotes = emotes.filter { text.contains(markedEmote(it.key)) }
    val usedMentions = mentions.filter { text.contains(it.key) }
    val usedRooms = roomLinks.filter { text.contains(it.key) }
    if (usedEmotes.isEmpty() && usedMentions.isEmpty() && usedRooms.isEmpty()) return null
    var html = runCatching { client.markdownToHtml(text) }.getOrNull()
        ?: text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\n", "<br>")
    for ((name, userId) in usedMentions) {
        html = html.replace(name, "<a href=\"https://matrix.to/#/$userId\">$name</a>")
    }
    for ((label, link) in usedRooms.entries.sortedByDescending { it.key.length }) {
        html = html.replace(label, "<a href=\"$link\">$label</a>")
    }
    for ((code, image) in usedEmotes) {
        html = html.replace(
            markedEmote(code),
            "<img data-mx-emoticon height=\"32\" src=\"${image.url}\" alt=\":$code:\" title=\":$code:\">",
        )
    }
    return html.withoutEmoteMarks()
}

/** Picked custom emoji are prefixed with a word joiner, so shortcodes typed by hand stay text */
private const val EMOTE_MARK = "\u2060"

internal fun markedEmote(code: String) = "$EMOTE_MARK:$code:"

internal fun String.withoutEmoteMarks() = replace(EMOTE_MARK, "")

/** A message's custom emoji as pack images, by shortcode, to send again when it is edited */
internal fun emotesIn(blocks: List<RichBlock>): Map<String, PackImage> =
    blocks.emoticons().entries.associate { (text, url) ->
        val code = text.trim(':')
        code to PackImage(shortcode = code, url = url, emoticon = true, sticker = false)
    }

private val markedEmotePattern = Regex("$EMOTE_MARK:([^\\s:]+):")

/** Where a picked custom emoji's image is drawn over the composer text */
private const val EMOJI_SPACE = "\u2003"

private val linkUrlPattern = Regex("^https?://[^\\s<>\"()]+$", RegexOption.IGNORE_CASE)

/** `[label](url)` when [url] is a web link and [label] is plain text on one line (not a link itself) */
internal fun markdownLink(label: String, url: String): String? {
    val link = url.trim()
    if (!linkUrlPattern.matches(link) || label.isBlank() || linkUrlPattern.matches(label.trim())) return null
    if (label.any { it == '[' || it == ']' || it == '\n' || it == '\r' }) return null
    return "[$label]($link)"
}

/** Turns the selected text into a link to [pasted]; false (nothing changed) when that doesn't apply */
private fun linkSelection(state: TextFieldState, pasted: String): Boolean {
    val selection = state.selection
    if (selection.collapsed) return false
    val link = markdownLink(state.text.substring(selection.min, selection.max), pasted) ?: return false
    state.edit {
        replace(selection.min, selection.max, link)
        this.selection = TextRange(selection.min + link.length)
    }
    return true
}

private fun ByteArray.startsWith(vararg bytes: Int) = size >= bytes.size && bytes.indices.all { this[it] == bytes[it].toByte() }

private fun displayName(context: Context, uri: Uri): String? = runCatching {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
    }
}.getOrNull()?.takeIf { it.isNotBlank() }

/** A small preview of an image for the attachment tray */
private suspend fun thumbnail(data: ByteArray): Bitmap? = withContext(Dispatchers.Default) {
    // Follows the photo's EXIF orientation, so camera shots are not shown sideways
    MediaMetadata.decodeImage(data, 320)
}

private val COMPOSER_HEIGHT = 48.dp

@Composable
private fun Bubble(
    icon: String,
    label: String,
    iconSize: Dp = WZ.SizeIcon.md,
    weight: PhWeight = PhWeight.regular,
    tint: Color = theme.textPrimary,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .size(COMPOSER_HEIGHT)
            .floatingGlass(CircleShape, theme.bgTertiary)
            .clickable(onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(icon, weight, size = iconSize, tint = tint)
    }
}

/**
 * Shows picked mentions and @room, @everyone or @all as pills while typing, like sent messages, and
 * leaves a gap for the image of each picked custom emoji
 */
private class MentionOutput(
    private val mentions: Map<String, String>,
    private val emotes: Set<String>,
    private val ownUserId: String?,
    private val colors: MentionColors,
) : OutputTransformation {
    override fun TextFieldBuffer.transformOutput() {
        if (emotes.isNotEmpty()) {
            val original = asCharSequence().toString()
            for (match in markedEmotePattern.findAll(original).toList().asReversed()) {
                if (match.groupValues[1] in emotes) replace(match.range.first, match.range.last + 1, EMOJI_SPACE)
            }
        }
        val text = asCharSequence().toString()
        val taken = BooleanArray(text.length)
        fun pill(range: IntRange, isOwn: Boolean) {
            if (range.any { taken[it] }) return
            range.forEach { taken[it] = true }
            addStyle(colors.pill(isOwn), range.first, range.last + 1)
        }
        for ((label, userId) in mentions.entries.sortedByDescending { it.key.length }) {
            if (label.isEmpty()) continue
            var start = text.indexOf(label)
            while (start >= 0) {
                pill(start until start + label.length, userId == ownUserId)
                start = text.indexOf(label, start + label.length)
            }
        }
        for (range in RoomMention.ranges(text)) pill(range, isOwn = true)
    }
}

/**
 * Sliding sideways over the text moves the cursor, with a magnifier over it. Only a touch that starts with no text
 * selected does this, so the selection handles, the long press and the field's own scrolling keep working. It is
 * always attached and asks [focused] at each touch, so the field's modifiers never change while it is being typed in.
 */
@Composable
private fun Modifier.slidesCursor(
    state: TextFieldState,
    emotes: Set<String>,
    scroll: ScrollState,
    focused: () -> Boolean,
    layout: () -> TextLayoutResult?,
): Modifier {
    val haptics = LocalHapticFeedback.current
    val currentEmotes by rememberUpdatedState(emotes)
    var lens by remember { mutableStateOf(Offset.Unspecified) }
    return magnifier(sourceCenter = { lens })
        .pointerInput(state) {
            // Where the text starts inside the field's padding
            val origin = Offset(WZ.Space.space6.toPx(), WZ.Space.space5.toPx())
            fun moveTo(position: Offset) {
                val result = layout() ?: return
                val scrolled = Offset(0f, scroll.value.toFloat())
                val shown = result.getOffsetForPosition(position - origin + scrolled)
                val cursor = typedOffset(state.text, currentEmotes, shown)
                if (state.selection != TextRange(cursor)) {
                    state.edit { selection = TextRange(cursor) }
                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                }
                lens = result.getCursorRect(shown).center + origin - scrolled
            }
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                // Only while typing: an unfocused or empty field leaves a sideways swipe to going back
                if (!focused() || state.text.isEmpty()) return@awaitEachGesture
                if (down.type != PointerType.Touch || !state.selection.collapsed) return@awaitEachGesture
                // Null when the field took the touch first: a long press that selects, or scrolling its lines
                val start = awaitHorizontalTouchSlopOrCancellation(down.id) { change, _ -> change.consume() }
                    ?: return@awaitEachGesture
                try {
                    moveTo(start.position)
                    horizontalDrag(start.id) { change ->
                        change.consume()
                        moveTo(change.position)
                    }
                } finally {
                    lens = Offset.Unspecified
                }
            }
        }
}

/**
 * The place in the typed [text] of the cursor at [shown] in the text as displayed, where each picked custom emoji
 * (`:shortcode:` behind a mark) is one character
 */
internal fun typedOffset(text: CharSequence, emotes: Set<String>, shown: Int): Int {
    var offset = shown
    if (emotes.isNotEmpty()) {
        for (match in markedEmotePattern.findAll(text)) {
            if (match.groupValues[1] !in emotes) continue
            if (match.range.first >= offset) break
            offset += match.value.length - EMOJI_SPACE.length
        }
    }
    return offset.coerceIn(0, text.length)
}

@Composable
private fun InputField(
    state: TextFieldState,
    mentions: Map<String, String>,
    emotes: Map<String, PackImage>,
    ownUserId: String?,
    placeholder: String,
    modifier: Modifier = Modifier,
) {
    val colors = MentionColors(theme.mention, theme.accent)
    val emoteCodes = emotes.keys.toSet()
    val output = remember(mentions, emoteCodes, ownUserId, colors) { MentionOutput(mentions, emoteCodes, ownUserId, colors) }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    var focused by remember { mutableStateOf(false) }
    val scroll = rememberScrollState()
    val density = LocalDensity.current
    BasicTextField(
        state,
        modifier
            .fillMaxWidth()
            .onFocusChanged { focused = it.isFocused }
            .slidesCursor(state, emoteCodes, scroll, focused = { focused }) { layout }
            .heightIn(min = COMPOSER_HEIGHT)
            .padding(vertical = WZ.Space.space5, horizontal = WZ.Space.space6),
        textStyle = wizardFont(WZ.FontSize.lg).copy(color = theme.textPrimary, textDirection = TextDirection.Content),
        lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 6),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        outputTransformation = output,
        scrollState = scroll,
        onTextLayout = { result -> layout = result() },
        cursorBrush = SolidColor(theme.accent),
        decorator = { inner ->
            Box(Modifier.heightIn(min = COMPOSER_HEIGHT - WZ.Space.space5 * 2), contentAlignment = Alignment.CenterStart) {
                if (state.text.isEmpty()) {
                    Text(placeholder, style = wizardFont(WZ.FontSize.lg), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                // Full width, so text typed in the other direction lines up on its own side
                Box(Modifier.fillMaxWidth(), propagateMinConstraints = true) { inner() }
                // Each picked custom emoji's image, over the gap the output left for it
                val result = layout
                if (result != null && emotes.isNotEmpty()) {
                    val shown = result.layoutInput.text.text
                    val codes = markedEmotePattern.findAll(state.text).map { it.groupValues[1] }.filter { it in emotes }.toList()
                    var offset = 0
                    for (code in codes) {
                        val index = shown.indexOf(EMOJI_SPACE, offset).takeIf { it >= 0 } ?: break
                        offset = index + 1
                        val box = result.getBoundingBox(index)
                        val size = with(density) { minOf(box.width, box.height).toDp() }
                        PackThumb(
                            emotes.getValue(code).url,
                            Modifier
                                .offset { IntOffset(box.left.toInt(), (box.top + (box.height - size.toPx()) / 2).toInt()) }
                                .size(size),
                            rounded = false,
                        )
                    }
                }
            }
        },
    )
}

@Composable
private fun FormatBar(
    modifier: Modifier,
    selectionHasLines: Boolean,
    onWrap: (String, String, Boolean) -> Unit,
    onPrefix: ((Int) -> String) -> Unit,
    onClose: (() -> Unit)?,
) {
    // The same options as the web's toolbar, written as the Markdown sending turns into formatting
    Row(modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
        FormatButton("text-b", tr("composer.formatting.bold")) { onWrap("**", "**", false) }
        FormatButton("text-italic", tr("composer.formatting.italic")) { onWrap("_", "_", false) }
        FormatButton("text-strikethrough", tr("composer.formatting.strikethrough")) { onWrap("~~", "~~", false) }
        FormatButton("code", tr("composer.formatting.code")) {
            if (selectionHasLines) onWrap("```\n", "\n```", true) else onWrap("`", "`", false)
        }
        FormatButton("text-h", tr("composer.formatting.heading")) { onPrefix { "# " } }
        FormatButton("list-bullets", tr("composer.formatting.bulletList")) { onPrefix { "- " } }
        FormatButton("list-numbers", tr("composer.formatting.numberedList")) { onPrefix { "$it. " } }
        FormatButton("quotes", tr("composer.formatting.quote")) { onPrefix { "> " } }
        FormatButton("link", tr("composer.formatting.link")) { onWrap("[", "](https://)", false) }
        if (onClose != null) FormatButton("x", tr("common.close"), tint = theme.textMuted, onClick = onClose)
    }
}

@Composable
private fun FormatButton(icon: String, label: String, tint: Color = theme.textPrimary, onClick: () -> Unit) {
    Box(
        Modifier
            .size(WZ.Space.space10, WZ.Space.space9)
            .clip(RoundedCornerShape(WZ.Radius.md))
            .clickable(onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(icon, size = WZ.SizeIcon.sm, tint = tint)
    }
}

@Composable
private fun ContextBar(icon: String, title: String, text: String, emotes: Map<String, String>, name: Pair<String, Color>? = null, onClose: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = WZ.Space.space5)
            .padding(top = WZ.Space.space4, bottom = WZ.Space.space1),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        PhIcon(icon, tint = theme.textMuted)
        // One line: who (or what) it is about, then the message itself
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
            Text(
                contextTitle(title, name),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            EmojiText(text, emotes, wizardFont(WZ.FontSize.sm), theme.textMuted, Modifier.weight(1f), maxLines = 1)
        }
        Box(Modifier.clip(CircleShape).clickable(onClick = onClose)) {
            PhIcon("x-circle", size = WZ.SizeIcon.md, tint = theme.textMuted, contentDescription = tr("common.cancel"))
        }
    }
}

/** The context bar's title with the person's name in their colour */
private fun contextTitle(title: String, name: Pair<String, Color>?): AnnotatedString = buildAnnotatedString {
    append(title)
    val (text, color) = name ?: return@buildAnnotatedString
    val start = title.indexOf(text).takeIf { text.isNotEmpty() && it >= 0 } ?: return@buildAnnotatedString
    addStyle(SpanStyle(color = color, fontWeight = FontWeight.SemiBold), start, start + text.length)
}

@Composable
private fun AttachmentTray(
    attachments: List<PendingAttachment>,
    preparing: Int,
    uploadPrefs: VideoPlan.UploadPrefs,
    uploadLimit: Long,
    uploads: Map<Long, UploadState>,
    onRemove: (PendingAttachment) -> Unit,
    onRetry: (PendingAttachment) -> Unit,
    onQualityChange: (PendingAttachment) -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = WZ.Space.space5)
            .padding(top = WZ.Space.space5),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        attachments.forEach { attachment ->
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                Box {
                    Box(
                        Modifier.size(WZ.SizeAvatar.xl).clip(RoundedCornerShape(WZ.Radius.lg)).background(theme.fill),
                        contentAlignment = Alignment.Center,
                    ) {
                        val thumb = attachment.thumbnail
                        if (thumb != null) {
                            Image(thumb.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        } else {
                            Column(
                                Modifier.padding(WZ.Space.space3),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                            ) {
                                if (attachment.isVideo) {
                                    PhIcon("video-camera", PhWeight.fill, size = WZ.SizeIcon.md, tint = theme.textMuted)
                                } else {
                                    PhIcon("file", size = WZ.SizeIcon.md, tint = theme.textMuted)
                                }
                                Text(attachment.file.name, style = wizardFont(WZ.FontSize.xs), color = theme.textMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = WZ.Space.space3, y = -WZ.Space.space3)
                            .clip(CircleShape)
                            .background(theme.overlay)
                            .clickable { onRemove(attachment) },
                    ) {
                        PhIcon("x-circle", size = WZ.SizeIcon.md, tint = theme.textOnAccent, contentDescription = tr("common.remove"))
                    }
                }
                VideoQualityChip(attachment, uploadPrefs, uploadLimit) { onQualityChange(attachment) }
                UploadChip(uploads[attachment.id]) { onRetry(attachment) }
            }
        }
        repeat(preparing) {
            val label = tr("composer.preparing")
            Box(
                Modifier
                    .size(WZ.SizeAvatar.xl)
                    .clip(RoundedCornerShape(WZ.Radius.lg))
                    .background(theme.fill)
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                Spinner(color = theme.textMuted)
            }
        }
    }
}

/** Whether the pictures and videos in the tray go out as one gallery message */
@Composable
private fun SendAsGalleryRow(checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .toggleable(checked, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = WZ.Space.space5)
            .padding(top = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Column(Modifier.weight(1f)) {
            Text(tr("attachment.sendAsGallery"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
            Text(tr("attachment.sendAsGalleryNote"), style = wizardFont(WZ.FontSize.xs), color = theme.textMuted)
        }
        // The whole row is the switch
        Switch(checked, onCheckedChange = null, colors = SwitchDefaults.colors(checkedTrackColor = theme.accent))
    }
}

/** The background upload of one attachment: how far it got, done, or failed with a way to try again */
@Composable
private fun UploadChip(state: UploadState?, onRetry: () -> Unit) {
    when (state?.status) {
        UploadStatus.Uploading -> {
            val label = tr("attachment.uploading")
            Box(
                Modifier
                    .width(72.dp)
                    .height(WZ.Space.space1)
                    .clip(CircleShape)
                    .background(theme.fill)
                    .semantics { contentDescription = label },
            ) {
                Box(Modifier.fillMaxWidth(state.progress).fillMaxHeight().background(theme.accent))
            }
        }
        UploadStatus.Done -> PhIcon("check", PhWeight.bold, size = WZ.SizeIcon.sm, tint = theme.success, contentDescription = tr("common.done"))
        UploadStatus.Failed -> Box(
            Modifier.clip(CircleShape).clickable(onClick = onRetry).padding(WZ.Space.space1),
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("arrow-clockwise", PhWeight.bold, size = WZ.SizeIcon.sm, tint = theme.danger, contentDescription = tr("common.retry"))
        }
        null -> Unit
    }
}

/**
 * What a video will be sent as, with its expected size, and a menu to change it. Only for videos the
 * settings or the server limit make worth shrinking, and only where the device can encode them.
 */
@Composable
private fun VideoQualityChip(attachment: PendingAttachment, prefs: VideoPlan.UploadPrefs, uploadLimit: Long, onChange: () -> Unit) {
    val size = attachment.file.length()
    // A video over the server limit can only be sent by shrinking it, so it always gets the choice
    if (!attachment.isVideo || !VideoCompressor.isSupported || (size < prefs.minBytes && size <= uploadLimit)) return
    val choices = VideoPlan.choices(attachment.meta, size, prefs, uploadLimit)
    val wanted = attachment.pick ?: VideoPlan.defaultQuality(prefs, size, uploadLimit, true)
    val chosen = choices.firstOrNull { it.quality == wanted } ?: choices.first()
    var open by remember { mutableStateOf(false) }

    val original = tr("attachment.qualityOriginal")
    val smart = tr("attachment.qualitySmart")
    fun name(quality: VideoQuality) = when (quality) {
        VideoQuality.Original -> original
        VideoQuality.Smart -> smart
        is VideoQuality.Fixed -> "${quality.height}p"
    }

    val menuItems = choices.map { choice ->
        val choiceSize = choice.size
        val label = when {
            choiceSize == null -> name(choice.quality)
            choice.quality == VideoQuality.Original -> "${name(choice.quality)} · ${FileSize.format(choiceSize)}"
            else -> "${name(choice.quality)} · ${L10n.format("attachment.qualityEstimate", FileSize.format(choiceSize))}"
        }
        MenuItem(label, icon = if (choice.quality == chosen.quality) "check" else null) {
            attachment.pick = choice.quality
            onChange()
        }
    }
    val chosenSize = chosen.size
    val summary = if (chosen.quality != VideoQuality.Original && chosenSize != null) {
        L10n.format("attachment.shrinkTo", FileSize.format(size), FileSize.format(chosenSize))
    } else {
        name(chosen.quality)
    }
    Box {
        Row(
            Modifier
                .clip(RoundedCornerShape(WZ.Radius.lg))
                .background(theme.fill)
                .clickable { open = true }
                .padding(horizontal = WZ.Space.space3, vertical = WZ.Space.space1)
                .semantics { contentDescription = summary },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space1),
        ) {
            Text(summary, style = wizardFont(WZ.FontSize.xs), color = theme.textSecondary, maxLines = 1)
            PhIcon("caret-up-down", size = WZ.SizeIcon.sm, tint = theme.textMuted)
        }
        WizardMenu(open, { open = false }, menuItems)
    }
}

/** A small card above the composer for errors, with an optional action such as retry */
@Composable
private fun Notice(text: String, action: String? = null, modifier: Modifier = Modifier, onAction: () -> Unit = {}) {
    Row(
        modifier
            .fillMaxWidth()
            .floatingGlass(RoundedCornerShape(WZ.Radius.xl), theme.bgTertiary)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        PhIcon("warning-circle", size = WZ.SizeIcon.sm, tint = theme.danger)
        Text(text, Modifier.weight(1f), style = wizardFont(WZ.FontSize.sm), color = theme.textPrimary)
        if (action != null) {
            Text(
                action,
                Modifier.clickable(onClick = onAction),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.accent,
            )
        }
    }
}

/** A shortcode matches when it, or one of its words (split on _, - and camelCase), starts with [query] */
internal fun shortcodeMatches(code: String, query: String): Boolean {
    val parts = code.replace(Regex("([a-z0-9])([A-Z])"), "$1 $2").split('_', '-', ' ').map { it.lowercase() }
    return code.lowercase().startsWith(query) || parts.any { it.startsWith(query) }
}

/** Exact matches first, then prefix and word matches, shorter codes, then the most used */
private fun <T> List<T>.rankedFor(query: String, code: (T) -> String, uses: (T) -> Long): List<T> =
    sortedWith(
        compareByDescending<T> { code(it).lowercase() == query }
            .thenByDescending { code(it).lowercase().startsWith(query) }
            .thenByDescending { shortcodeMatches(code(it), query) }
            .thenBy { code(it).length }
            .thenByDescending { uses(it) },
    )

/** Lets a screen show the composer's suggestions above it (see [ComposerSuggestions]) */
class ComposerOverlay {
    internal var suggestions by mutableStateOf<List<Suggestion>>(emptyList())
    internal var onPick: (Suggestion) -> Unit = {}
}

@Composable
fun ComposerSuggestions(overlay: ComposerOverlay, room: RoomSummary, modifier: Modifier = Modifier) {
    if (overlay.suggestions.isEmpty()) return
    Box(modifier) { SuggestionList(overlay.suggestions, room) { overlay.onPick(it) } }
}

@Composable
private fun SuggestionList(suggestions: List<Suggestion>, room: RoomSummary, onPick: (Suggestion) -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .floatingGlass(RoundedCornerShape(WZ.Radius.xl), theme.bgTertiary)
            .padding(vertical = WZ.Space.space2),
    ) {
        suggestions.forEach { suggestion ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = WZ.Space.space10)
                    .clickable { onPick(suggestion) }
                    .padding(horizontal = WZ.Space.space5),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
            ) {
                when (suggestion) {
                    is Suggestion.MemberItem -> {
                        val member = suggestion.member
                        Avatar(member.displayName ?: member.userId, member.avatarUrl, WZ.SizeAvatar.sm, id = member.userId)
                        Text(
                            member.displayName ?: member.userId,
                            style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                            color = theme.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            member.userId,
                            Modifier.weight(1f, fill = false),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    is Suggestion.RoomMentionItem -> {
                        val name = suggestion.label.drop(1)
                        Avatar(name, room.avatarUrl, WZ.SizeAvatar.sm, initial = true, id = room.id)
                        Text(
                            name,
                            style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                            color = theme.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            tr("timeline.roomMentionNotify"),
                            Modifier.weight(1f, fill = false),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    is Suggestion.RoomItem -> {
                        Avatar(suggestion.name, suggestion.avatarUrl, WZ.SizeAvatar.sm, initial = true, id = suggestion.id)
                        Text(
                            suggestion.name,
                            style = wizardFont(WZ.FontSize.md, FontWeight.Medium),
                            color = theme.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        suggestion.detail?.let {
                            Text(
                                it,
                                Modifier.weight(1f, fill = false),
                                style = wizardFont(WZ.FontSize.sm),
                                color = theme.textMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    is Suggestion.EmojiItem -> {
                        Box(Modifier.widthIn(min = WZ.Space.space8), contentAlignment = Alignment.Center) {
                            Text(suggestion.emoji.e, fontSize = WZ.SizeIcon.lg.value.sp)
                        }
                        Text(
                            ":${suggestion.emoji.s.firstOrNull() ?: suggestion.emoji.label}:",
                            style = wizardFont(WZ.FontSize.md),
                            color = theme.textPrimary,
                            maxLines = 1,
                        )
                    }
                    is Suggestion.Custom -> {
                        PackThumb(suggestion.image.url, Modifier.size(WZ.Space.space8))
                        Text(":${suggestion.image.shortcode}:", style = wizardFont(WZ.FontSize.md), color = theme.textPrimary, maxLines = 1)
                    }
                    is Suggestion.Command -> {
                        Text(
                            "/${suggestion.name}",
                            Modifier.widthIn(min = WZ.SizeAvatar.xl),
                            style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                            color = theme.textPrimary,
                            maxLines = 1,
                        )
                        Text(
                            suggestion.description,
                            Modifier.weight(1f, fill = false),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun VoiceRow(recorder: VoiceRecorder, onSend: () -> Unit) {
    val recording = recorder.recording
    val activeRecording = recorder.state == VoiceRecorder.State.recording
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
        Bubble("trash", tr("composer.voice.cancel"), tint = theme.error) { recorder.cancel() }
        Row(
            Modifier
                .weight(1f)
                .height(COMPOSER_HEIGHT)
                .floatingGlass(CircleShape, theme.bgTertiary)
                .padding(
                    start = if (recording == null) WZ.Space.space5 else 0.dp,
                    end = if (recording == null) WZ.Space.space2 else WZ.Space.space5,
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (recording == null) {
                Box(Modifier.size(WZ.Space.space4).clip(CircleShape).background(if (activeRecording) theme.danger else theme.textMuted))
                Spacer(Modifier.width(WZ.Space.space4))
                VoiceTime(recorder.elapsed)
                Spacer(Modifier.width(WZ.Space.space4))
                RecordingWaveform(recorder.samples.takeLast(60), Modifier.weight(1f).height(WZ.Space.space8))
                Spacer(Modifier.width(WZ.Space.space2))
                val pauseLabel = if (activeRecording) tr("composer.voice.pause") else tr("composer.voice.resume")
                Box(
                    Modifier
                        .touchTarget()
                        .size(WZ.Space.space9, WZ.Space.space10)
                        .clip(CircleShape)
                        .clickable { recorder.togglePause() }
                        .semantics { contentDescription = pauseLabel },
                    contentAlignment = Alignment.Center,
                ) {
                    PhIcon(
                        if (activeRecording) "pause" else "record",
                        if (activeRecording) PhWeight.fill else PhWeight.regular,
                        size = WZ.SizeIcon.md,
                        tint = if (activeRecording) theme.textMuted else theme.danger,
                    )
                }
            } else {
                VoicePreview(recorder.playback, recording)
            }
        }
        AnimatedContent(
            recording != null,
            transitionSpec = { scaleIn() + fadeIn() togetherWith scaleOut() + fadeOut() },
            label = "voice",
        ) { recorded ->
            if (!recorded) {
                Bubble("stop", tr("composer.voice.stop"), weight = PhWeight.fill, onClick = recorder::stop)
                return@AnimatedContent
            }
            val label = tr("composer.voice.send")
            Box(
                Modifier
                    .size(COMPOSER_HEIGHT)
                    .clip(CircleShape)
                    .background(theme.accent)
                    .clickable(onClick = onSend)
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                PhIcon("paper-plane-right", PhWeight.fill, size = WZ.SizeIcon.md, tint = theme.textOnAccent)
            }
        }
    }
}

@Composable
private fun RowScope.VoicePreview(playback: AudioPlayback, recording: VoiceRecorder.Recording) {
    LaunchedEffect(playback, playback.isPlaying) {
        while (playback.isPlaying && isActive) {
            playback.tick()
            delay(50)
        }
    }
    val label = if (playback.isPlaying) tr("voiceMessagePlayer.pause") else tr("voiceMessagePlayer.play")
    Box(
        Modifier
            .size(COMPOSER_HEIGHT)
            .clip(CircleShape)
            .clickable { playback.toggle { recording.file } }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(if (playback.isPlaying) "pause" else "play", PhWeight.fill, size = WZ.SizeIcon.md, tint = theme.textPrimary)
    }
    Spacer(Modifier.width(WZ.Space.space2))
    VoiceTime(recording.duration * if (playback.progress > 0f) playback.progress else 1f)
    Spacer(Modifier.width(WZ.Space.space4))
    WaveformView(recording.waveform, playback.progress, Modifier.weight(1f).height(WZ.Space.space8))
}

@Composable
private fun VoiceTime(duration: Double) {
    val seconds = duration.toInt()
    Text(
        "%d:%02d".format(seconds / 60, seconds % 60),
        style = wizardFont(WZ.FontSize.md).copy(fontFeatureSettings = "tnum"),
        color = theme.textPrimary,
    )
}

private fun isAnimatedImage(data: ByteArray): Boolean {
    fun ascii(at: Int, text: String) = at + text.length <= data.size && text.indices.all { data[at + it] == text[it].code.toByte() }
    return when {
        ascii(0, "GIF") -> (0 until data.size - 1).count { data[it] == 0x21.toByte() && data[it + 1] == 0xF9.toByte() } > 1
        ascii(0, "RIFF") && ascii(8, "WEBPVP8X") -> data.size > 20 && data[20].toInt() and 0x02 != 0
        data.startsWith(0x89, 0x50) -> {
            val idat = (0 until data.size - 4).firstOrNull { ascii(it, "IDAT") } ?: data.size
            (0 until idat - 4).any { ascii(it, "acTL") }
        }
        else -> false
    }
}
