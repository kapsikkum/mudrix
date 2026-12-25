package chat.mudrix.android.ui.voice

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.rtc.PlayResult
import chat.mudrix.android.matrix.rtc.RoomSoundboards
import chat.mudrix.android.matrix.rtc.Soundboard
import chat.mudrix.android.ui.space.LocalSpaceGraph
import chat.mudrix.android.matrix.rtc.SoundboardClip
import chat.mudrix.android.matrix.rtc.SoundboardSound
import chat.mudrix.android.ui.BarTextButton
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.SoundPack
import chat.mudrix.core.SoundPackSource
import chat.mudrix.tokens.WZ

/** The call's soundboard: your own pack, the room's and its spaces' packs, and the standard sounds */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SoundboardSheet(roomId: String, onDismiss: () -> Unit) {
    val session = LocalSession.current
    var packs by remember { mutableStateOf<List<SoundPack>>(emptyList()) }
    var roomPacks by remember { mutableStateOf<List<SoundPack>>(emptyList()) }
    var canEditRoom by remember { mutableStateOf(false) }
    var personalBoard by remember { mutableStateOf<List<SoundboardSound>>(emptyList()) }
    var ownBoard by remember { mutableStateOf<List<SoundboardSound>>(emptyList()) }
    var origins by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var access by remember { mutableStateOf(RoomSoundboards.Access.ok) }
    var editing by remember { mutableStateOf(false) }
    var reloads by remember { mutableIntStateOf(0) }
    var editor by remember { mutableStateOf<Pair<BoardTarget, SoundboardSound?>?>(null) }
    val graph = LocalSpaceGraph.current

    LaunchedEffect(session.client, roomId, reloads) {
        val client = session.client ?: return@LaunchedEffect
        val all = runCatching { client.soundboardPacks(roomId) }.getOrDefault(emptyList())
        packs = all
        personalBoard = all.firstOrNull { it.source == SoundPackSource.mine }?.sounds?.map(Soundboard::toSound).orEmpty()
        val own = runCatching { client.roomSoundPacks(roomId) }.getOrNull()
        roomPacks = own?.packs.orEmpty()
        ownBoard = roomPacks.flatMap { pack -> pack.sounds.map(Soundboard::toSound) }
        canEditRoom = own?.canEdit == true
        origins = all.mapNotNull { pack -> pack.roomId?.let { it to (pack.roomName ?: pack.name.orEmpty()) } }
            .filter { it.first != roomId }
            .toMap()
        session.userId?.let { access = RoomSoundboards.access(client, graph, roomId, it) }
    }

    val personal = packs.firstOrNull { it.source == SoundPackSource.mine }?.let(Soundboard::clips).orEmpty()
    val builtIn = packs.firstOrNull { it.source == SoundPackSource.builtIn }?.let(Soundboard::clips).orEmpty()
    val ownClips = roomPacks.flatMap(Soundboard::clips)
    val spacePacks = packs.filter { it.source == SoundPackSource.space && it.sounds.isNotEmpty() }
    val roomKey = roomPacks.firstOrNull()?.stateKey.orEmpty()

    fun press(clip: SoundboardClip) {
        when (access) {
            RoomSoundboards.Access.roomDisabled -> return CopyToast.show(L10n.format("soundboard.play.roomDisabled"), CopyToast.Kind.note)
            RoomSoundboards.Access.forbidden -> return CopyToast.show(L10n.format("soundboard.play.forbidden"), CopyToast.Kind.note)
            RoomSoundboards.Access.ok -> Unit
        }
        val message = when (Soundboard.press(roomId, clip)) {
            PlayResult.Ok -> null
            PlayResult.Disabled -> "soundboard.play.disabled"
            PlayResult.NotInCall -> "soundboard.play.notInCall"
            PlayResult.RateLimited, PlayResult.Cooldown -> "soundboard.play.rateLimited"
            PlayResult.Error -> "soundboard.play.error"
        }
        message?.let {
            CopyToast.show(L10n.format(it), if (it.endsWith(".error")) CopyToast.Kind.error else CopyToast.Kind.note)
        }
    }

    /** Taps play a clip, or open it for editing while "Edit sounds" is on */
    fun tapPersonal(clip: SoundboardClip) {
        if (editing) personalBoard.firstOrNull { it.id == clip.id }?.let { editor = BoardTarget.Personal to it } else press(clip)
    }

    fun tapRoom(clip: SoundboardClip) {
        val key = clip.packStateKey ?: roomKey
        if (editing && canEditRoom) ownBoard.firstOrNull { it.id == clip.id }?.let { editor = BoardTarget.Room(roomId, key) to it } else press(clip)
    }

    WizardSheet(onDismiss) {
        SheetTopBar(
            tr("soundboard.panel.title"),
            leading = {
                BarTextButton(
                    tr(if (editing) "common.done" else "soundboard.panel.editSounds"),
                    { editing = !editing },
                    enabled = personal.isNotEmpty() || (canEditRoom && ownBoard.isNotEmpty()),
                )
            },
            trailing = { BarTextButton(tr("common.done"), onDismiss, bold = true) },
        )
        Column(
            Modifier
                .fillMaxWidth()
                .background(theme.bgSecondary)
                .heightIn(max = 520.dp)
                .verticalScroll(rememberScrollState())
                .padding(WZ.Space.space5),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        ) {
            if (editing) Text(tr("soundboard.panel.editHint"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            SectionHeader(tr("soundboard.panel.yourSounds"), tr("soundboard.panel.addToYours")) { editor = BoardTarget.Personal to null }
            if (personal.isEmpty()) {
                Text(tr("soundboard.panel.emptyPersonal"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            } else {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3), verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    personal.forEach { ClipButton(it, editing) { tapPersonal(it) } }
                }
            }
            if (ownClips.isNotEmpty() || canEditRoom) {
                SectionHeader(
                    tr("soundboard.panel.roomSounds"),
                    if (canEditRoom) tr("soundboard.panel.addToRoom") else null,
                ) { editor = BoardTarget.Room(roomId, roomKey) to null }
                if (ownClips.isEmpty()) {
                    Text(tr("soundboard.panel.emptyRoomManage"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
                } else {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3), verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                        ownClips.forEach { ClipButton(it, editing && canEditRoom) { tapRoom(it) } }
                    }
                }
            }
            spacePacks.forEach { pack ->
                val origin = pack.roomId.orEmpty()
                Section(tr("soundboard.panel.fromSpace", origins[origin].orEmpty().ifEmpty { origin }))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3), verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    Soundboard.clips(pack).forEach { ClipButton(it) { press(it) } }
                }
            }
            if (builtIn.isNotEmpty()) {
                Section(tr("soundboard.panel.defaultSounds"))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3), verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                    builtIn.forEach { ClipButton(it) { press(it) } }
                }
            }
            Spacer(Modifier.navigationBarsPadding())
        }
    }
    editor?.let { (target, sound) ->
        SoundEditorSheet(target, sound, onDismiss = { editor = null }, onChanged = {
            reloads++
            RoomSoundboards.reset()
        })
    }
}

@Composable
private fun Section(title: String) {
    Text(title, style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
}

/** A section title with, when allowed, a button to add a clip to it */
@Composable
private fun SectionHeader(title: String, addLabel: String?, onAdd: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
        if (addLabel != null) {
            Box(Modifier.clip(CircleShape).clickable(onClick = onAdd).padding(WZ.Space.space2)) {
                PhIcon("plus-circle", size = WZ.SizeIcon.lg, tint = theme.accent, contentDescription = addLabel)
            }
        }
    }
}

@Composable
private fun ClipButton(clip: SoundboardClip, editing: Boolean = false, onClick: () -> Unit) {
    Row(
        Modifier
            .clip(RoundedCornerShape(WZ.Radius.lg))
            .background(if (editing) theme.accent.copy(alpha = 0.18f) else theme.fill)
            .clickable(onClick = onClick)
            .padding(horizontal = WZ.Space.space4, vertical = WZ.Space.space3),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        clip.emoji?.let { Text(it, style = wizardFont(WZ.FontSize.xl)) }
        Text(clip.name, style = wizardFont(WZ.FontSize.md, FontWeight.Medium), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
