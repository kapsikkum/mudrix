package chat.mudrix.android.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ExploreModel
import chat.mudrix.android.matrix.ExploreServer
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.PublicRoom
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.WizardSearchField
import chat.mudrix.android.ui.CloseButton

private enum class ExploreTab { featured, home, other }

/** The public room directory of matrix.org, your server or another one */
@Composable
fun ExploreSheet(roomList: RoomListModel, onDismiss: () -> Unit, onPreview: (RoomPreviewRequest) -> Unit, onOpen: (String) -> Unit) {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    val model = remember(session.client) { session.client?.let { ExploreModel(it, scope) } }
    var tab by remember { mutableStateOf(ExploreTab.featured) }
    var otherServer by remember { mutableStateOf("") }
    var search by remember { mutableStateOf("") }
    var joining by remember { mutableStateOf(setOf<String>()) }
    var knocked by remember { mutableStateOf(setOf<String>()) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var serverError by remember { mutableStateOf<String?>(null) }
    var slowHint by remember { mutableStateOf(false) }

    val homeServer = session.userId?.split(":", limit = 2)?.getOrNull(1) ?: "your server"
    val currentServer = when (tab) {
        ExploreTab.featured -> "matrix.org"
        ExploreTab.home -> null
        ExploreTab.other -> otherServer.ifEmpty { null }
    }

    fun reload() {
        val server = when (tab) {
            ExploreTab.featured -> "matrix.org"
            ExploreTab.home -> null
            ExploreTab.other -> otherServer.ifEmpty { null }
        }
        model?.load(server, if (tab == ExploreTab.featured) null else search)
    }

    fun select(newTab: ExploreTab) {
        tab = newTab
        serverError = null
        reload()
    }

    fun goToOtherServer() {
        // Say what is wrong with the address instead of asking the directory and failing there (#408)
        val name = ExploreServer.normalize(otherServer)
        if (name == null) {
            serverError = L10n.format("explore.serverInvalid")
            return
        }
        otherServer = name
        serverError = null
        select(ExploreTab.other)
    }

    fun isKnocked(room: PublicRoom) = room.id in knocked || room.id in roomList.knockedIds

    fun join(room: PublicRoom) {
        if (isKnocked(room)) return
        if (roomList.isJoined(room.id)) {
            onOpen(room.id)
            onDismiss()
            return
        }
        joining = joining + room.id
        errorMessage = null
        val via = currentServer ?: homeServer
        scope.launch {
            try {
                if (room.joinRule == "knock") {
                    session.requireClient.knock(room.id, null, listOf(via))
                    knocked = knocked + room.id
                    return@launch
                }
                val roomId = session.joinTarget(room.id, listOf(via))
                onOpen(roomId)
                onDismiss()
            } catch (e: Exception) {
                errorMessage = if (room.joinRule == "knock") {
                    L10n.format("explore.knockFailed", e.message ?: e.toString())
                } else {
                    L10n.format("common.joinFailed", e.message ?: e.toString())
                }
            } finally {
                joining = joining - room.id
            }
        }
    }

    LaunchedEffect(model) { reload() }

    // A directory that has said nothing for a while gets a word, not just a spinner (#408);
    // the effect restarts whenever the load or its emptiness changes, cancelling the wait
    LaunchedEffect(model?.isLoading, model?.rooms?.isEmpty()) {
        slowHint = false
        if (model?.isLoading == true && model?.rooms?.isEmpty() == true) {
            delay(ExploreServer.TAKING_LONG_MS)
            slowHint = ExploreServer.isTakingLong(
                loading = model?.isLoading == true,
                hasRooms = model?.rooms?.isEmpty() == false,
                elapsedMs = ExploreServer.TAKING_LONG_MS,
            )
        }
    }

    WizardSheet(onDismiss) {
        SheetTopBar(
            tr("explore.title"),
            leading = { CloseButton(onDismiss) },
        )
        Column(
            Modifier
                .fillMaxHeight()
                .background(theme.bgSecondary)
                .imePadding()
                .padding(horizontal = WZ.Space.space6)
                .padding(top = WZ.Space.space4),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space5),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(CircleShape)
                    .background(theme.bgPrimary)
                    .border(1.dp, theme.border, CircleShape)
                    .padding(WZ.Space.space1),
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Pill(tr("explore.tabFeatured"), tab == ExploreTab.featured) { select(ExploreTab.featured) }
                Pill(homeServer, tab == ExploreTab.home, Modifier.weight(1f, fill = false)) { select(ExploreTab.home) }
                Row(
                    Modifier
                        .weight(1f)
                        .height(WZ.Space.space9)
                        .clip(CircleShape)
                        .background(if (tab == ExploreTab.other) theme.bgSecondary else Color.Transparent)
                        .padding(horizontal = WZ.Space.space4),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                ) {
                    InlineField(
                        otherServer,
                        { otherServer = it; serverError = null },
                        tr("settings.privacy.other"),
                        wizardFont(WZ.FontSize.sm, FontWeight.Medium),
                        KeyboardType.Uri,
                        Modifier.weight(1f),
                        onSubmit = ::goToOtherServer,
                    )
                    if (otherServer.isNotEmpty()) {
                        Box(Modifier.clip(CircleShape).clickable(onClick = ::goToOtherServer).padding(WZ.Space.space1)) {
                            PhIcon("arrow-right", PhWeight.bold, size = WZ.SizeIcon.xs, tint = theme.control, contentDescription = tr("explore.go"))
                        }
                    }
                }
            }
            serverError?.let { message ->
                Text(message, style = wizardFont(WZ.FontSize.sm), color = theme.error)
            }
            if (tab != ExploreTab.featured) {
                WizardSearchField(search, { search = it }, tr("explore.searchPlaceholder"), onSearch = ::reload)
            }
            if (model != null) Box(Modifier.weight(1f)) {
                Results(
                    model,
                    if (tab == ExploreTab.featured) tr("explore.featuredSpaces") else tr("explore.publicRoomsOn", currentServer ?: homeServer),
                    isJoined = { roomList.isJoined(it.id) && !isKnocked(it) },
                    isKnocked = ::isKnocked,
                    joining = joining,
                    errorMessage = errorMessage,
                    slowHint = slowHint,
                    onRetry = ::reload,
                    onJoin = ::join,
                    onPreview = { room -> onPreview(RoomPreviewRequest(room.id, listOf(currentServer ?: homeServer), room)) },
                )
            }
        }
    }
}

@Composable
private fun Pill(title: String, selected: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier
            .height(WZ.Space.space9)
            .clip(CircleShape)
            .background(if (selected) theme.bgSecondary else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = WZ.Space.space5),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            title,
            style = wizardFont(WZ.FontSize.sm, FontWeight.Medium),
            color = if (selected) theme.textPrimary else theme.textMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun InlineField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    style: TextStyle,
    keyboardType: KeyboardType,
    modifier: Modifier = Modifier,
    onSubmit: () -> Unit,
) {
    BasicTextField(
        value,
        onValueChange,
        modifier,
        textStyle = style.copy(color = theme.textPrimary),
        singleLine = true,
        cursorBrush = SolidColor(theme.control),
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, autoCorrectEnabled = false, imeAction = ImeAction.Go),
        keyboardActions = KeyboardActions(onGo = { onSubmit() }),
        decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) Text(placeholder, style = style, color = theme.textMuted, maxLines = 1)
                inner()
            }
        },
    )
}

@Composable
private fun Results(
    model: ExploreModel,
    title: String,
    isJoined: (PublicRoom) -> Boolean,
    isKnocked: (PublicRoom) -> Boolean,
    joining: Set<String>,
    errorMessage: String?,
    slowHint: Boolean,
    onRetry: () -> Unit,
    onJoin: (PublicRoom) -> Unit,
    onPreview: (PublicRoom) -> Unit,
) {
    LazyColumn(
        Modifier.fillMaxWidth(),
        contentPadding = PaddingValues(bottom = WZ.Space.space6),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        item(key = "title") {
            Text(
                title,
                style = wizardFont(WZ.FontSize.sm, FontWeight.Bold).copy(letterSpacing = 0.5.sp),
                color = theme.textMuted,
            )
        }
        val error = errorMessage ?: model.error?.let { L10n.format("explore.fetchError", it) }
        if (error != null) {
            item(key = "error") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(error, Modifier.weight(1f), style = wizardFont(WZ.FontSize.sm), color = theme.error)
                    // A failed directory load can simply be asked again (#408); a failed join is
                    // retried from its card's button, so it gets no second way to retry here
                    if (errorMessage == null) {
                        TextButton(onClick = onRetry) {
                            Text(tr("common.retry"), style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.control)
                        }
                    }
                }
            }
        }
        if (slowHint && model.isLoading && model.rooms.isEmpty()) {
            item(key = "slow") {
                Text(tr("explore.takingLong"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            }
        }
        if (model.rooms.isEmpty() && !model.isLoading && model.error == null) {
            item(key = "empty") {
                Column(
                    Modifier.fillMaxWidth().padding(vertical = WZ.Space.space9),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space2),
                ) {
                    Text(tr("explore.noResults"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
                    Text(tr("explore.tryADifferentSearch"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, textAlign = TextAlign.Center)
                }
            }
        }
        items(model.rooms, key = { it.id }) { room ->
            RoomCard(room, isJoined(room), isKnocked(room), room.id in joining, { onPreview(room) }) { onJoin(room) }
            if (room.id == model.rooms.lastOrNull()?.id) LaunchedEffect(room.id) { model.loadNextPage() }
        }
        if (model.isLoading) {
            item(key = "loading") {
                Box(Modifier.fillMaxWidth().padding(WZ.Space.space6), contentAlignment = Alignment.Center) { Spinner() }
            }
        }
        item(key = "bottom") { Box(Modifier.navigationBarsPadding()) }
    }
}

private fun formatCount(count: Long): String =
    if (count >= 1000) String.format(Locale.getDefault(), "%.1fk", count / 1000.0) else "$count"

/** "1.2k members": the translation takes a number, so the shortened count goes in its place */
internal fun memberCountText(count: Long): String {
    if (count < 1000) return L10n.plural("room.settings.roles.memberCount", count.toInt(), count.toInt())
    val marker = 987654321
    return L10n.format("explore.memberCount", marker).replace(String.format(Locale.getDefault(), "%d", marker), formatCount(count))
}

@Composable
private fun RoomCard(room: PublicRoom, isJoined: Boolean, isKnocked: Boolean, isJoining: Boolean, onClick: () -> Unit, onJoin: () -> Unit) {
    val name = room.name ?: room.alias ?: room.id
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(WZ.Radius.md))
            .background(theme.bgPrimary)
            .border(1.dp, theme.border, RoundedCornerShape(WZ.Radius.md))
            .clickable(onClick = onClick)
            .padding(WZ.Space.space5),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
            Avatar(name, room.avatarUrl, WZ.SizeAvatar.md, cornerRadius = WZ.Radius.sm, initial = true, id = room.id)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
                Text(name, style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                room.alias?.let {
                    Text(it, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        room.topic?.takeIf { it.isNotEmpty() }?.let {
            Text(it, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2),
            ) {
                PhIcon("users", size = WZ.SizeIcon.sm, tint = theme.textMuted)
                Text(memberCountText(room.memberCount), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            }
            Box(
                Modifier
                    .height(WZ.Space.space9)
                    .alpha(if (isJoining || isKnocked) 0.6f else 1f)
                    .clip(CircleShape)
                    .background(if (isJoined || isKnocked) theme.bgTertiary else theme.accent)
                    .clickable(enabled = !isJoining && !isKnocked, onClick = onJoin)
                    .padding(horizontal = WZ.Space.space5),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    when {
                        isKnocked -> tr("explore.knocking")
                        isJoined -> tr("common.open")
                        isJoining -> tr("explore.joining")
                        room.joinRule == "knock" -> tr("explore.knock")
                        else -> tr("common.join")
                    },
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = if (isJoined || isKnocked) theme.textPrimary else theme.textOnAccent,
                )
            }
        }
    }
}
