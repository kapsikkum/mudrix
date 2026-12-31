package chat.mudrix.android.ui.room

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import chat.mudrix.android.matrix.ChatEntry
import chat.mudrix.android.matrix.TimelineModel
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.RoomSummary
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton

/** The room's pinned messages, newest first */
@Composable
fun PinnedMessagesScreen(room: RoomSummary, client: MudrixClient, canPin: Boolean, onJump: (ChatEntry) -> Unit, onBack: () -> Unit) {
    val timeline = remember(room.id) { TimelineModel(client, room.id, pinnedOnly = true) }
    DisposableEffect(timeline) { onDispose { timeline.close() } }
    LaunchedEffect(timeline) { timeline.start() }
    val audioPlaybacks = rememberAudioPlaybacks(timeline)
    val scope = rememberCoroutineScope()
    val unpin: (ChatEntry) -> Unit = { scope.launch { timeline.togglePin(it) } }
    val actions = PinnedActions(jump = onJump, unpin = unpin.takeIf { canPin })
    val messages = timeline.entries
        .filter { it.kind !is ChatEntry.Kind.DateDivider && it.kind !is ChatEntry.Kind.System && it.kind !is ChatEntry.Kind.Call }
        .map { it.copy(isGrouped = false) }
        .asReversed()

    Column(Modifier.fillMaxSize().background(theme.bgSecondary)) {
        WizardTopBar(tr("room.header.pinnedMessages"), onBack = onBack)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            CompositionLocalProvider(LocalAudioPlaybacks provides audioPlaybacks) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = LocalBottomBarInset.current)) {
                    items(messages, key = { it.id }) { entry ->
                        if (canPin) {
                            val state = rememberSwipeToDismissBoxState(
                                confirmValueChange = { value ->
                                    if (value == SwipeToDismissBoxValue.EndToStart) unpin(entry)
                                    false
                                },
                            )
                            SwipeToDismissBox(
                                state,
                                enableDismissFromStartToEnd = false,
                                backgroundContent = {
                                    Row(
                                        Modifier.fillMaxSize().background(theme.accent).padding(horizontal = WZ.Space.space8),
                                        horizontalArrangement = Arrangement.End,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(tr("timeline.unpin"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textOnAccent)
                                    }
                                },
                            ) {
                                Box(Modifier.background(theme.bgSecondary).padding(vertical = WZ.Space.space2)) {
                                    MessageRow(entry, isPrivateRoom = room.isDirect, pinned = actions)
                                }
                            }
                        } else {
                            Box(Modifier.padding(vertical = WZ.Space.space2)) { MessageRow(entry, isPrivateRoom = room.isDirect, pinned = actions) }
                        }
                    }
                }
            }
            if (messages.isEmpty()) {
                EmptyState(
                    tr("timeline.pinnedEmpty"),
                    "push-pin",
                    Modifier.align(Alignment.Center),
                    description = tr("timeline.pinImportantMessagesFrom"),
                )
            }
        }
    }
}

/** An event's JSON */
@Composable
fun SourceSheet(json: String, onDismiss: () -> Unit) {
    WizardSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).background(theme.bgSecondary)) {
            Box(Modifier.fillMaxWidth().height(WZ.Space.space11).padding(horizontal = WZ.Space.space3)) {
                Box(Modifier.align(Alignment.CenterEnd)) { BarButton("copy", tr("common.copy"), { copyToClipboard(json) }) }
                Text(
                    tr("timeline.viewSource"),
                    Modifier.align(Alignment.CenterStart).padding(start = WZ.Space.space11 + WZ.Space.space2),
                    style = wizardFont(WZ.FontSize.xl),
                    color = theme.textPrimary,
                )
                Box(Modifier.align(Alignment.CenterStart)) { CloseButton(onDismiss) }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                SelectionContainer {
                    Text(
                        json,
                        Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .horizontalScroll(rememberScrollState())
                            .padding(WZ.Space.space6)
                            .navigationBarsPadding(),
                        style = wizardFont(WZ.SizeIcon.xs.value.sp).copy(fontFamily = FontFamily.Monospace),
                        color = theme.textPrimary,
                        softWrap = false,
                    )
                }
            }
        }
    }
}

/** A message's text in a sheet where any part of it can be selected and copied */
@Composable
fun SelectTextSheet(text: String, onDismiss: () -> Unit) {
    WizardSheet(onDismiss) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.92f).background(theme.bgSecondary)) {
            Box(Modifier.fillMaxWidth().height(WZ.Space.space11).padding(horizontal = WZ.Space.space3)) {
                Box(Modifier.align(Alignment.CenterEnd)) { BarButton("copy", tr("common.copy"), { copyToClipboard(text) }) }
                Text(
                    tr("timeline.selectText"),
                    Modifier.align(Alignment.CenterStart).padding(start = WZ.Space.space11 + WZ.Space.space2),
                    style = wizardFont(WZ.FontSize.xl),
                    color = theme.textPrimary,
                )
                Box(Modifier.align(Alignment.CenterStart)) { CloseButton(onDismiss) }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                SelectionContainer {
                    Text(
                        text,
                        Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4)
                            .navigationBarsPadding(),
                        style = wizardFont(WZ.FontSize.lg),
                        color = theme.textPrimary,
                    )
                }
            }
        }
    }
}
