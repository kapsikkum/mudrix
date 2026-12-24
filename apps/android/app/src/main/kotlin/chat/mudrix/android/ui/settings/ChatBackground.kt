package chat.mudrix.android.ui.settings

import android.graphics.Bitmap
import android.graphics.Rect
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.matrix.ChatBackgroundStyle
import chat.mudrix.android.matrix.MediaMetadata
import chat.mudrix.android.ui.BarButton
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.SheetTopBar
import chat.mudrix.android.ui.people.ActionRow
import chat.mudrix.android.ui.people.rememberImagePicker
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** What the room screen draws behind its messages, as picked in Appearance */
@Composable
fun ChatBackground(modifier: Modifier = Modifier) {
    val prefs = LocalPrefs.current
    ChatBackgroundFill(prefs.chatBackground, prefs.chatBackgroundImage, prefs.chatBackgroundDim, prefs.chatBackgroundPattern, modifier)
}

@Composable
private fun ChatBackgroundFill(
    style: ChatBackgroundStyle,
    image: ImageBitmap?,
    dim: Float,
    pattern: Float,
    modifier: Modifier = Modifier,
    patternScale: Float = 1f,
) {
    Box(modifier.background(theme.bgSecondary)) {
        when (style) {
            ChatBackgroundStyle.default -> Unit
            ChatBackgroundStyle.pattern -> BubblePattern(theme.textMuted.copy(alpha = pattern), patternScale, Modifier.fillMaxSize())
            ChatBackgroundStyle.photo -> if (image != null) {
                Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                Box(Modifier.fillMaxSize().background(theme.bgSecondary.copy(alpha = dim)))
            }
        }
    }
}

/** Rows of small speech bubbles, every other one facing the other way */
@Composable
private fun BubblePattern(color: Color, scale: Float, modifier: Modifier = Modifier) {
    val density = LocalDensity.current
    Canvas(modifier) {
        val unit = with(density) { 1.dp.toPx() } * scale
        val bubble = 24 * unit
        val alongX = 56 * unit
        val lineGap = 44 * unit
        val left = bubblePath(bubble, mirrored = false)
        val right = bubblePath(bubble, mirrored = true)
        val first = floor(-bubble / lineGap).toInt()
        val last = ceil(size.height / lineGap).toInt()
        val columns = (size.width / alongX).toInt() + 1
        for (line in first..last) {
            val shift = if ((line and 1) == 0) 0f else alongX / 2
            for (column in -1..columns) {
                translate(column * alongX + shift, line * lineGap) {
                    drawPath(if (((line + column) and 1) == 0) left else right, color)
                }
            }
        }
    }
}

/** A rounded speech bubble with a tail and three dots cut out, `size` wide */
private fun bubblePath(size: Float, mirrored: Boolean): Path {
    fun x(at: Float) = if (mirrored) size - at * size else at * size
    val bodyHeight = size * 0.72f
    val body = Path().apply { addRoundRect(RoundRect(0f, 0f, size, bodyHeight, CornerRadius(size * 0.26f))) }
    val tail = Path().apply {
        moveTo(x(0.18f), bodyHeight - size * 0.08f)
        lineTo(x(0.1f), size)
        lineTo(x(0.5f), bodyHeight - size * 0.08f)
        close()
    }
    val dots = Path().apply {
        val radius = size * 0.07f
        listOf(0.3f, 0.5f, 0.7f).forEach { addOval(androidx.compose.ui.geometry.Rect(Offset(size * it, bodyHeight / 2), radius)) }
    }
    val outline = Path().apply { op(body, tail, PathOperation.Union) }
    return Path().apply { op(outline, dots, PathOperation.Difference) }
}

private class PreviewSource(val style: ChatBackgroundStyle, val image: Bitmap?, val isNew: Boolean)

/** The background picker in Appearance: default, pattern or a photo, each opening a full-screen preview to adjust */
@Composable
internal fun ChatBackgroundSection() {
    val prefs = LocalPrefs.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var previewing by remember { mutableStateOf<PreviewSource?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val pick = rememberImagePicker { uri ->
        scope.launch {
            val data = readBytes(context, uri) ?: return@launch
            val image = withContext(Dispatchers.Default) { MediaMetadata.decodeImage(data, 3000) } ?: return@launch
            previewing = PreviewSource(ChatBackgroundStyle.photo, image, isNew = true)
        }
    }
    val adjust: (ChatBackgroundStyle) -> Unit = { style ->
        if (style != ChatBackgroundStyle.default) {
            val image = if (style == ChatBackgroundStyle.photo) prefs.chatBackgroundImage?.asAndroidBitmap() else null
            previewing = PreviewSource(style, image, isNew = false)
        }
    }
    val open: (ChatBackgroundStyle) -> Unit = { style ->
        if (style == ChatBackgroundStyle.photo && prefs.chatBackgroundImage == null) {
            pick()
        } else if (style != prefs.chatBackground) {
            prefs.chatBackground = style
        } else {
            adjust(style)
        }
    }

    SettingsSection(tr("settings.appearance.chatBackground")) {
        SettingsItem {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5, Alignment.CenterHorizontally)) {
                BackgroundTile(ChatBackgroundStyle.default, tr("settings.appearance.chatBackgroundDefault"), open)
                BackgroundTile(ChatBackgroundStyle.pattern, tr("settings.appearance.chatBackgroundBubbles"), open)
                BackgroundTile(ChatBackgroundStyle.photo, tr("settings.appearance.chatBackgroundPhoto"), open)
            }
        }
        if (prefs.chatBackground != ChatBackgroundStyle.default) {
            SettingsDivider()
            ActionRow(tr("settings.appearance.chatBackgroundAdjust"), "sliders", { adjust(prefs.chatBackground) })
        }
        if (prefs.chatBackground == ChatBackgroundStyle.photo && prefs.chatBackgroundImage != null) {
            SettingsDivider()
            ActionRow(tr("settings.appearance.chatBackgroundChoosePhoto"), "image", pick)
            SettingsDivider()
            ActionRow(tr("settings.appearance.chatBackgroundRemovePhoto"), "trash", { prefs.removeChatBackgroundPhoto() }, color = theme.danger)
        }
    }
    error?.let { StatusText(it) }

    previewing?.let { source ->
        ChatBackgroundPreview(source, prefs.chatBackgroundDim, prefs.chatBackgroundPattern, onCancel = { previewing = null }) { image, dim, pattern ->
            previewing = null
            scope.launch {
                runCatching { if (image != null) withContext(Dispatchers.IO) { prefs.setChatBackgroundPhoto(image) } }
                    .onSuccess {
                        if (source.style == ChatBackgroundStyle.photo) prefs.chatBackgroundDim = dim
                        if (source.style == ChatBackgroundStyle.pattern) prefs.chatBackgroundPattern = pattern
                        prefs.chatBackground = source.style
                        error = null
                    }
                    .onFailure { error = L10n.format("settings.appearance.chatBackgroundSaveFailed", it.text) }
            }
        }
    }
}

@Composable
private fun BackgroundTile(style: ChatBackgroundStyle, label: String, open: (ChatBackgroundStyle) -> Unit) {
    val prefs = LocalPrefs.current
    val selected = prefs.chatBackground == style
    val shape = RoundedCornerShape(WZ.Radius.lg)
    Column(
        Modifier
            .clip(RoundedCornerShape(WZ.Radius.md))
            .clickable(role = Role.RadioButton) { open(style) }
            .semantics { this.selected = selected }
            .padding(WZ.Space.space1),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
    ) {
        Box(
            Modifier
                .size(72.dp, 120.dp)
                .clip(shape)
                .border(if (selected) 2.5.dp else 1.dp, if (selected) theme.accent else theme.border, shape),
            contentAlignment = Alignment.Center,
        ) {
            ChatBackgroundFill(
                style, prefs.chatBackgroundImage, prefs.chatBackgroundDim, prefs.chatBackgroundPattern, Modifier.fillMaxSize(), patternScale = 0.5f,
            )
            if (style == ChatBackgroundStyle.photo && prefs.chatBackgroundImage == null) {
                PhIcon("image", size = WZ.SizeIcon.lg, tint = theme.textMuted)
            }
        }
        Text(
            label,
            style = wizardFont(WZ.FontSize.sm, if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = if (selected) theme.textPrimary else theme.textMuted,
        )
    }
}

private const val MAX_DIM = 0.8f

/** Full-screen preview over the sample chat: pinch and drag a photo into place and pick its dimming, or the pattern's strength */
@Composable
private fun ChatBackgroundPreview(
    source: PreviewSource,
    initialDim: Float,
    initialPattern: Float,
    onCancel: () -> Unit,
    onDone: (Bitmap?, Float, Float) -> Unit,
) {
    var dim by remember { mutableFloatStateOf(initialDim) }
    var pattern by remember { mutableFloatStateOf(initialPattern) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val image = remember(source) { source.image?.asImageBitmap() }
    Dialog(
        onCancel,
        DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        BoxWithConstraints(Modifier.fillMaxSize().background(theme.bgSecondary)) {
            val density = LocalDensity.current
            val screen = with(density) { Size(maxWidth.toPx(), maxHeight.toPx()) }
            val bitmap = source.image
            val base = if (bitmap != null) max(screen.width / bitmap.width, screen.height / bitmap.height) else 1f

            fun clamp(proposed: Offset, scale: Float): Offset {
                if (bitmap == null) return Offset.Zero
                val maxX = (bitmap.width * base * scale - screen.width) / 2
                val maxY = (bitmap.height * base * scale - screen.height) / 2
                return Offset(proposed.x.coerceIn(-maxX, maxX), proposed.y.coerceIn(-maxY, maxY))
            }

            if (image != null && bitmap != null) {
                Canvas(
                    Modifier
                        .fillMaxSize()
                        .pointerInput(source) {
                            detectTransformGestures { _, pan, gestureZoom, _ ->
                                zoom = (zoom * gestureZoom).coerceIn(1f, 6f)
                                offset = clamp(offset + pan, zoom)
                            }
                        },
                ) {
                    val shown = Size(bitmap.width * base * zoom, bitmap.height * base * zoom)
                    drawImage(
                        image,
                        dstOffset = IntOffset(
                            ((size.width - shown.width) / 2 + offset.x).roundToInt(),
                            ((size.height - shown.height) / 2 + offset.y).roundToInt(),
                        ),
                        dstSize = IntSize(shown.width.roundToInt(), shown.height.roundToInt()),
                    )
                }
                Box(Modifier.fillMaxSize().background(theme.bgSecondary.copy(alpha = dim)))
            } else if (source.style == ChatBackgroundStyle.pattern) {
                BubblePattern(theme.textMuted.copy(alpha = pattern), 1f, Modifier.fillMaxSize())
            }

            Column(Modifier.fillMaxSize()) {
                SheetTopBar(
                    tr("settings.appearance.chatBackgroundPreview"),
                    leading = { BarButton("x", tr("common.cancel"), onCancel) },
                    trailing = {
                        BarButton("check", tr("common.done"), {
                            val changed = bitmap != null && (source.isNew || zoom != 1f || offset != Offset.Zero)
                            onDone(if (changed && bitmap != null) render(bitmap, screen, base * zoom, offset) else null, dim, pattern)
                        })
                    },
                    statusBarPadding = true,
                )
                Box(Modifier.padding(top = WZ.Space.space4)) { ChatPreview() }
                Spacer(Modifier.weight(1f))
                Column(
                    Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .padding(WZ.Space.space5),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                ) {
                    if (bitmap != null) {
                        Text(
                            tr("settings.appearance.chatBackgroundHint"),
                            Modifier
                                .clip(CircleShape)
                                .background(theme.bgPrimary.copy(alpha = 0.8f))
                                .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
                            style = wizardFont(WZ.FontSize.sm, FontWeight.Medium),
                            color = theme.textPrimary,
                        )
                        SliderCard(
                            tr("settings.appearance.chatBackgroundDim"),
                            MAX_DIM - dim,
                            0f..MAX_DIM,
                            { dim = MAX_DIM - it },
                            { PhIcon("sun", size = WZ.SizeIcon.sm, tint = theme.textMuted) },
                            { PhIcon("sun", size = WZ.SizeIcon.lg, tint = theme.textPrimary) },
                        )
                    } else {
                        SliderCard(
                            tr("settings.appearance.chatBackgroundPattern"),
                            pattern,
                            0.04f..0.3f,
                            { pattern = it },
                            { BubbleIcon(20.dp, theme.textPrimary.copy(alpha = 0.3f)) },
                            { BubbleIcon(20.dp, theme.textPrimary) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SliderCard(
    label: String,
    value: Float,
    range: ClosedFloatingPointRange<Float>,
    onChange: (Float) -> Unit,
    low: @Composable () -> Unit,
    high: @Composable () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(WZ.Radius.xl))
            .background(theme.bgPrimary.copy(alpha = 0.92f))
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
    ) {
        low()
        Slider(
            value = value,
            onValueChange = onChange,
            valueRange = range,
            modifier = Modifier.weight(1f).semantics { contentDescription = label },
            colors = SliderDefaults.colors(thumbColor = theme.accent, activeTrackColor = theme.accent, inactiveTrackColor = theme.fill),
        )
        high()
    }
}

@Composable
private fun BubbleIcon(size: Dp, color: Color) {
    Canvas(Modifier.size(size)) { drawPath(bubblePath(this.size.width, mirrored = false), color) }
}

/** The part of the photo the preview shows, at the screen's shape and at most 2400 pixels tall */
private fun render(source: Bitmap, screen: Size, scale: Float, offset: Offset): Bitmap {
    val shown = Size(source.width * scale, source.height * scale)
    val left = (shown.width / 2 - screen.width / 2 - offset.x) / scale
    val top = (shown.height / 2 - screen.height / 2 - offset.y) / scale
    val crop = Rect(
        left.roundToInt().coerceAtLeast(0),
        top.roundToInt().coerceAtLeast(0),
        min(source.width, (left + screen.width / scale).roundToInt()),
        min(source.height, (top + screen.height / scale).roundToInt()),
    )
    val outputHeight = min(screen.height, 2400f).roundToInt()
    val outputWidth = (outputHeight * screen.width / screen.height).roundToInt()
    val output = Bitmap.createBitmap(outputWidth, outputHeight, Bitmap.Config.ARGB_8888)
    android.graphics.Canvas(output).drawBitmap(source, crop, Rect(0, 0, outputWidth, outputHeight), android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG))
    return output
}
