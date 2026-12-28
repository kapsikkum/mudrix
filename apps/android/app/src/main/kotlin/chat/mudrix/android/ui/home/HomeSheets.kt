package chat.mudrix.android.ui.home

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.derivedStateOf
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import chat.mudrix.android.matrix.RoomListModel
import chat.mudrix.android.matrix.SidebarSelection
import chat.mudrix.android.matrix.UnreadState
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.GroupedSection
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.LocalBottomBarInset
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.MentionBadge
import chat.mudrix.android.ui.PrimaryButton
import chat.mudrix.android.ui.RowDivider
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.WizardSheet
import chat.mudrix.android.ui.WizardTextField
import chat.mudrix.android.ui.WizardTopBar
import chat.mudrix.android.ui.copyToClipboard
import chat.mudrix.android.ui.people.CreateRoomSheet
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.core.SpaceSummary
import chat.mudrix.tokens.WZ
import chat.mudrix.android.ui.CloseButton
import chat.mudrix.android.ui.WizardSearchField

/** The Spaces tab: a grid of the joined spaces, plus "Create or join" and "Explore" */
@Composable
fun SpacesScreen(roomList: RoomListModel, onCreateSpace: () -> Unit, onExplore: () -> Unit) {
    val navigator = LocalNavigator.current
    var search by remember { mutableStateOf("") }
    val spaces = if (search.isEmpty()) roomList.spaces else roomList.spaces.filter { it.name.contains(search, ignoreCase = true) }

    Column(Modifier.fillMaxSize().background(theme.bgPrimary)) {
        val gridState = rememberLazyGridState()
        val scrolled by remember { derivedStateOf { gridState.firstVisibleItemIndex > 0 || gridState.firstVisibleItemScrollOffset > 0 } }
        WizardTopBar(tr("room.settings.permissions.groups.spaces"), large = true, collapsed = scrolled) {
            BarButton("plus", tr("space.chooseCreateJoin"), onCreateSpace)
            BarButton("compass", tr("explore.title"), onExplore)
        }
        WizardSearchField(
            search,
            { search = it },
            tr("common.search"),
            Modifier.padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space2),
        )
        LazyVerticalGrid(
            GridCells.Adaptive(92.dp),
            Modifier.fillMaxSize(),
            state = gridState,
            contentPadding = PaddingValues(
                start = WZ.Space.space6,
                end = WZ.Space.space6,
                top = WZ.Space.space4,
                bottom = LocalBottomBarInset.current + WZ.Space.space6,
            ),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space7),
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space6),
        ) {
            if (spaces.isEmpty() && search.isNotEmpty()) {
                item(key = "none", span = { GridItemSpan(maxLineSpan) }) {
                    Text(
                        tr("common.noResults"),
                        style = wizardFont(WZ.FontSize.md),
                        color = theme.textMuted,
                        textAlign = TextAlign.Center,
                    )
                }
            } else if (spaces.isEmpty() && roomList.isLoaded) {
                // Without any space yet: the two ways to get one
                item(key = "start", span = { GridItemSpan(maxLineSpan) }) {
                    Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space4)) { SpaceCards(onCreateSpace, onExplore) }
                }
            }
            items(spaces, key = { it.id }) { space ->
                SpaceGridItem(
                    space,
                    roomList.unreadState(SidebarSelection.Space(space.id)),
                    onMarkRead = { roomList.markAsReadInBackground(roomList.rooms(SidebarSelection.Space(space.id))) },
                ) {
                    navigator.push(Route.Space(space.id))
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SpaceGridItem(space: SpaceSummary, unread: UnreadState, onMarkRead: () -> Unit, onOpen: () -> Unit) {
    var menuOpen by remember { mutableStateOf(false) }
    Box {
        SpaceTile(space.name, unread, Modifier.combinedClickable(onClick = onOpen, onLongClick = { menuOpen = true })) {
            Avatar(space.name, space.avatarUrl, WZ.SizeAvatar.xl, cornerRadius = WZ.Radius.xl, initial = true, id = space.id)
        }
        SpaceMenu(menuOpen, space.id, unread, onMarkRead) { menuOpen = false }
    }
}

/** The menu a space offers when long-pressed, in the grid and on the rail */
@Composable
internal fun SpaceMenu(
    expanded: Boolean,
    spaceId: String,
    unread: UnreadState,
    onMarkRead: () -> Unit,
    offset: DpOffset = DpOffset.Zero,
    onDismiss: () -> Unit,
) {
    WizardMenu(
        expanded,
        onDismiss,
        listOfNotNull(
            if (unread.unread) MenuItem(tr("common.markRead"), "envelope-simple-open") { onMarkRead() } else null,
            MenuItem(tr("common.copyLink"), "link-simple") {
                copyToClipboard("https://matrix.to/#/$spaceId", L10n.format("timeline.linkCopied"))
            },
        ),
        offset,
    )
}

@Composable
private fun SpaceTile(name: String, unread: UnreadState, modifier: Modifier = Modifier, icon: @Composable () -> Unit) {
    Column(
        modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        Box {
            icon()
            if (unread.mention) {
                MentionBadge(
                    unread.mentions,
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = WZ.Space.space3, y = -WZ.Space.space2)
                        .border(WZ.BorderWidth.thick, theme.bgPrimary, CircleShape),
                )
            } else if (unread.unread) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = WZ.Space.space2, y = -WZ.Space.space2)
                        .size(WZ.Space.space6)
                        .clip(CircleShape)
                        .background(theme.accent)
                        .border(WZ.BorderWidth.thick, theme.bgPrimary, CircleShape),
                )
            }
        }
        Text(
            name,
            style = wizardFont(WZ.FontSize.sm, FontWeight.Medium),
            color = theme.textPrimary,
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private enum class CreateSpaceMode { choose, create, join }

/** Create a new space or join one by address */
@Composable
fun CreateSpaceSheet(onDismiss: () -> Unit, onCreated: (String) -> Unit, onPreview: (RoomPreviewRequest) -> Unit) {
    var mode by remember { mutableStateOf(CreateSpaceMode.choose) }
    var joinTarget by remember { mutableStateOf("") }

    if (mode == CreateSpaceMode.create) {
        CreateRoomSheet(null, onDismiss, onSpaceCreated = onCreated, onBack = { mode = CreateSpaceMode.choose })
        return
    }

    // Shows the space first, to join (or ask to) from its preview
    fun join() {
        if (joinTarget.isBlank()) return
        onPreview(RoomPreviewRequest.parse(joinTarget))
        onDismiss()
    }

    WizardSheet(onDismiss) {
        SheetTopBar(
            tr(if (mode == CreateSpaceMode.join) "space.join.title" else "space.addSpace"),
            leading = {
                if (mode == CreateSpaceMode.choose) {
                    CloseButton(onDismiss)
                } else {
                    BarButton("arrow-left", tr("common.back"), { mode = CreateSpaceMode.choose }, tint = theme.textPrimary)
                }
            },
        )
        Column(
            Modifier
                .fillMaxWidth()
                .background(theme.bgSecondary)
                .verticalScroll(rememberScrollState())
                .imePadding()
                .navigationBarsPadding()
                .padding(vertical = WZ.Space.space6),
            verticalArrangement = Arrangement.spacedBy(WZ.Space.space6),
        ) {
            if (mode == CreateSpaceMode.choose) {
                GroupedSection {
                    Choice("plus-circle", tr("space.create.title"), tr("space.addSpaceHint")) { mode = CreateSpaceMode.create }
                    RowDivider()
                    Choice("link-simple", tr("space.join.title"), tr("space.joinHint")) { mode = CreateSpaceMode.join }
                }
            } else {
                Column(Modifier.padding(horizontal = WZ.Space.space6), verticalArrangement = Arrangement.spacedBy(WZ.Space.space6)) {
                    Field(tr("space.join.spaceId")) {
                        WizardTextField(
                            joinTarget,
                            { joinTarget = it },
                            "#spacename:server.org",
                            keyboardType = KeyboardType.Uri,
                            onSubmit = ::join,
                        )
                    }
                    PrimaryButton(tr("common.join"), ::join, enabled = joinTarget.isNotBlank())
                }
            }
        }
    }
}

/** A choice with its explanation under it, opening the next step */
@Composable
private fun Choice(icon: String, title: String, note: String, onClick: () -> Unit) {
    GroupedRow(title, icon = icon, subtitle = note, onClick = onClick)
}

@Composable
private fun Field(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
        Text(label, style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold), color = theme.textMuted)
        content()
    }
}
