package chat.mudrix.android.ui.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.CosmeticKind
import chat.mudrix.android.matrix.CosmeticPacks
import chat.mudrix.android.matrix.CosmeticUploads
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.MenuItem
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.WizardMenu
import chat.mudrix.android.ui.cosmetics.BuiltinEffect
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog
import chat.mudrix.android.ui.cosmetics.CosmeticImage
import chat.mudrix.android.ui.cosmetics.DecorationOverlay
import chat.mudrix.android.ui.cosmetics.FrameBox
import chat.mudrix.android.ui.cosmetics.NameplateBox
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

private val CAPTION_HEIGHT = 48.dp

/** How tall a kind's picture is in a tile */
private fun artHeight(kind: CosmeticKind): Dp = when (kind) {
    CosmeticKind.decoration -> 96.dp
    CosmeticKind.nameplate -> 64.dp
    CosmeticKind.profile_frame, CosmeticKind.effect -> 88.dp
}

/** How wide a tile is at least; a nameplate takes a whole row on a phone */
internal fun tileMinWidth(kind: CosmeticKind): Dp = if (kind == CosmeticKind.nameplate) 300.dp else 100.dp

/** Stills of a tile are asked from the server at this width; only the worn one and your own uploads play the real file */
private fun thumbWidth(kind: CosmeticKind): Int = when (kind) {
    CosmeticKind.decoration -> 128
    CosmeticKind.effect -> 192
    CosmeticKind.nameplate -> 320
    CosmeticKind.profile_frame -> 256
}

/**
 * One cosmetic. Tapping it wears it, tapping the one that is worn takes it off. A [menu] (your own uploads) opens from
 * the more button and from a long press.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun CosmeticTile(
    item: CosmeticPacks.Item,
    worn: Boolean,
    live: Boolean,
    ownName: String,
    ownAvatar: String?,
    onPress: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    menu: List<MenuItem>? = null,
) {
    var menuOpen by remember { mutableStateOf(false) }
    val action = L10n.format(if (worn) "settings.cosmetics.takeOff" else "settings.cosmetics.wear", item.name)
    val shape = RoundedCornerShape(WZ.Radius.lg)
    Column(
        modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.5f)
            .clip(shape)
            .background(theme.fill)
            .border(BorderStroke(if (worn) WZ.BorderWidth.thick else WZ.BorderWidth.thin, if (worn) theme.accent else theme.border), shape),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .height(artHeight(item.kind))
                .semantics(mergeDescendants = true) {
                    selected = worn
                    contentDescription = action
                }
                .combinedClickable(
                    enabled = enabled,
                    role = Role.Button,
                    onLongClick = if (menu != null) ({ menuOpen = true }) else null,
                    onClick = onPress,
                )
                .padding(WZ.Space.space3),
            contentAlignment = Alignment.Center,
        ) {
            TileArt(item, live, ownName, ownAvatar)
            if (worn) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .size(WZ.Space.space7)
                        .clip(CircleShape)
                        .background(theme.accent),
                    contentAlignment = Alignment.Center,
                ) {
                    PhIcon("check", PhWeight.bold, size = WZ.SizeIcon.xs, tint = theme.textOnAccent)
                }
            }
        }
        Row(
            Modifier
                .fillMaxWidth()
                .height(CAPTION_HEIGHT)
                .padding(start = WZ.Space.space4, end = if (menu != null) WZ.Space.space1 else WZ.Space.space4),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                item.name,
                Modifier.weight(1f),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (menu != null) {
                Box {
                    IconAction("dots-three", "${tr("common.more")}: ${item.name}", PhWeight.bold, theme.textMuted) { menuOpen = true }
                    WizardMenu(menuOpen, { menuOpen = false }, menu)
                }
            }
        }
    }
}

/** The first tile of your uploads: pick files to add */
@Composable
internal fun UploadTile(kind: CosmeticKind, uploading: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val radius = WZ.Radius.lg
    Column(
        modifier
            .fillMaxWidth()
            .heightIn(min = artHeight(kind) + CAPTION_HEIGHT)
            .clip(RoundedCornerShape(radius))
            .dashedBorder(theme.textMuted, radius)
            .clickable(enabled = !uploading, role = Role.Button, onClick = onClick)
            .padding(WZ.Space.space3),
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space2, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (uploading) Spinner(size = WZ.SizeIcon.md) else PhIcon("upload-simple", size = WZ.SizeIcon.md, tint = theme.textPrimary)
        Text(
            tr("settings.emojisStickers.upload"),
            style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
            color = theme.textPrimary,
            textAlign = TextAlign.Center,
        )
        Text(
            L10n.format("settings.cosmetics.uploadLimit", CosmeticUploads.maxMb(kind)),
            style = wizardFont(WZ.FontSize.xs),
            color = theme.textMuted,
            textAlign = TextAlign.Center,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private fun Modifier.dashedBorder(color: Color, radius: Dp): Modifier = drawBehind {
    drawRoundRect(
        color,
        cornerRadius = CornerRadius(radius.toPx()),
        style = Stroke(1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f))),
    )
}

@Composable
private fun TileArt(item: CosmeticPacks.Item, live: Boolean, ownName: String, ownAvatar: String?) {
    val context = LocalContext.current
    val value = remember(item) { CosmeticPacks.parseValue(CosmeticPacks.valueOf(item)) }
    val width = thumbWidth(item.kind)
    when (item.kind) {
        CosmeticKind.decoration -> {
            val art = remember(value) { CosmeticCatalog.decoration(context, value) }
            Box(contentAlignment = Alignment.Center) {
                Avatar(ownName, ownAvatar, WZ.SizeAvatar.md, id = LocalSession.current.userId)
                DecorationOverlay(art, WZ.SizeAvatar.md, animate = live, forTile = true)
            }
        }
        CosmeticKind.nameplate -> {
            val art = remember(value) { CosmeticCatalog.nameplate(context, value) }
            NameplateBox(
                art,
                Modifier.fillMaxWidth().height(56.dp).clip(RoundedCornerShape(WZ.Radius.md)),
                animate = live,
                artWidth = width,
                forTile = true,
            ) {
                Text(
                    ownName,
                    Modifier.align(Alignment.CenterStart).padding(start = WZ.Space.space4),
                    style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                    color = theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        CosmeticKind.profile_frame -> {
            val pieces = remember(value) { CosmeticCatalog.frame(context, value) }
            // A frame in pieces takes several large files; until it is worn, its one flat picture will do
            val flat = item.pieces.isNotEmpty() && !live && item.url.startsWith("mxc://")
            if (flat) {
                CosmeticImage(
                    CosmeticCatalog.Image.Media(item.url),
                    Modifier.fillMaxWidth().height(72.dp),
                    animate = false,
                    width = width,
                    forTile = true,
                )
            } else {
                FrameBox(
                    pieces,
                    Modifier.fillMaxWidth().height(72.dp).padding(horizontal = WZ.Space.space3),
                    animate = live,
                    artWidth = width,
                    forTile = true,
                ) {
                    MiniCard(Modifier.fillMaxSize())
                }
            }
        }
        CosmeticKind.effect -> {
            val art = remember(value) { CosmeticCatalog.effect(value) }
            MiniCard(Modifier.fillMaxWidth().height(72.dp)) {
                when (art) {
                    is CosmeticCatalog.Image.Builtin -> BuiltinEffect(art.id, Modifier.matchParentSize(), animate = live)
                    null -> Unit
                    else -> CosmeticImage(art, Modifier.matchParentSize(), contentScale = ContentScale.Crop, animate = live, width = width, forTile = true)
                }
            }
        }
    }
}

/** A small stand-in for a profile card, for the art that sits on one */
@Composable
private fun MiniCard(modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit = {}) {
    Box(modifier.clip(RoundedCornerShape(WZ.Radius.md)).background(theme.bgSecondary)) {
        Box(Modifier.fillMaxWidth().fillMaxHeight(0.45f).background(theme.accent.copy(alpha = 0.45f)))
        Box(
            Modifier
                .align(Alignment.CenterStart)
                .padding(start = WZ.Space.space4)
                .size(22.dp)
                .clip(CircleShape)
                .background(theme.textMuted),
        )
        content()
    }
}
