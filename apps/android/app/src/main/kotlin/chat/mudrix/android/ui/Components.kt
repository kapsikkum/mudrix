package chat.mudrix.android.ui

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.RadioButton
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.time.Instant
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.MudrixApplication
import chat.mudrix.android.matrix.AvatarPlaceholderStyle
import chat.mudrix.android.matrix.ConfirmChoice
import chat.mudrix.android.matrix.DisplayFormats
import chat.mudrix.android.matrix.TimeAgo
import chat.mudrix.android.ui.room.Formats
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.tokens.WZ
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion

@Composable
fun Avatar(
    name: String,
    url: String?,
    size: Dp = WZ.SizeAvatar.md,
    cornerRadius: Dp? = null,
    modifier: Modifier = Modifier,
    fallback: Bitmap? = null,
    // Rooms and spaces: always the name's first letter; people follow the avatar placeholder setting
    initial: Boolean = false,
    // The user or room id, which picks the placeholder colour (the name does when it is missing)
    id: String? = null,
) {
    val media = LocalMedia.current
    var image by remember(url, fallback) { mutableStateOf(url?.let { media?.cachedThumbnail(it) } ?: fallback) }
    val imageBitmap = remember(image) { image?.asImageBitmap() }
    LaunchedEffect(url, media) {
        if (url == null || media == null) {
            image = fallback
            return@LaunchedEffect
        }
        media.thumbnail(url, (size.value * 3).toInt())?.let { image = it }
    }
    val shape: Shape = if (cornerRadius == null) CircleShape else RoundedCornerShape(cornerRadius)
    Box(
        modifier
            .size(size)
            .clip(shape)
            // The colour is only for the placeholder; transparent pictures show what's behind them
            .background(if (image == null) theme.avatarColor(id, name) else Color.Transparent),
        contentAlignment = Alignment.Center,
    ) {
        if (imageBitmap != null) {
            Image(imageBitmap, null, Modifier.size(size), contentScale = ContentScale.Crop)
        } else if (initial || LocalPrefs.current.avatarPlaceholder == AvatarPlaceholderStyle.letter) {
            // The placeholder colours are deep enough for white in every theme
            Text(avatarLetter(name), color = Color.White, style = wizardFont((size.value * 0.4f).sp, FontWeight.SemiBold))
        } else {
            WizardMark(Color.White, Modifier.size(size * 0.58f))
        }
    }
}

/**
 * The mud mound in one colour. Facets are shaded by tone so the silhouette keeps its faceting
 * (same opacities as the web mark). The function keeps its upstream name; the artwork is Mudrix's.
 */
@Composable
fun WizardMark(color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val scale = minOf(this.size.width, this.size.height) / 400f
        mudFacets.forEach { facet ->
            drawPath(facet.path(scale), color.copy(alpha = color.alpha * mudToneAlpha[facet.tone]))
        }
    }
}

// Mud mound geometry, copied from apps/web/src/theme/mudMoundGeometry.ts (viewBox 0 0 400 400).
// tone 0 is the darkest facet, 5 the lightest.
private class MudFacet(val tone: Int, private val pts: FloatArray) {
    fun path(scale: Float): Path = Path().apply {
        moveTo(pts[0] * scale, pts[1] * scale)
        lineTo(pts[2] * scale, pts[3] * scale)
        lineTo(pts[4] * scale, pts[5] * scale)
        close()
    }

    fun androidPath(scale: Float): android.graphics.Path = android.graphics.Path().apply {
        moveTo(pts[0] * scale, pts[1] * scale)
        lineTo(pts[2] * scale, pts[3] * scale)
        lineTo(pts[4] * scale, pts[5] * scale)
        close()
    }
}

private fun mudFacet(tone: Int, x0: Int, y0: Int, x1: Int, y1: Int, x2: Int, y2: Int) =
    MudFacet(tone, floatArrayOf(x0.toFloat(), y0.toFloat(), x1.toFloat(), y1.toFloat(), x2.toFloat(), y2.toFloat()))

private val mudFacets = listOf(
    mudFacet(4, 60, 200, 130, 120, 125, 205),
    mudFacet(5, 130, 120, 210, 140, 125, 205),
    mudFacet(5, 130, 120, 210, 55, 210, 140),
    mudFacet(4, 210, 55, 280, 100, 210, 140),
    mudFacet(4, 280, 100, 285, 195, 210, 140),
    mudFacet(2, 280, 100, 340, 180, 285, 195),
    mudFacet(1, 340, 180, 365, 270, 285, 195),
    mudFacet(3, 40, 290, 60, 200, 125, 205),
    mudFacet(3, 40, 290, 125, 205, 105, 285),
    mudFacet(4, 125, 205, 210, 140, 200, 260),
    mudFacet(3, 210, 140, 285, 195, 200, 260),
    mudFacet(3, 125, 205, 200, 260, 105, 285),
    mudFacet(1, 285, 195, 300, 285, 200, 260),
    mudFacet(1, 285, 195, 365, 270, 300, 285),
    mudFacet(0, 365, 270, 330, 330, 300, 285),
    mudFacet(0, 330, 330, 180, 340, 300, 285),
    mudFacet(1, 300, 285, 180, 340, 200, 260),
    mudFacet(2, 200, 260, 180, 340, 105, 285),
    mudFacet(0, 105, 285, 180, 340, 95, 320),
    mudFacet(2, 40, 290, 105, 285, 95, 320),
    mudFacet(0, 95, 320, 180, 340, 90, 385),
)

/** The mud mound in one colour on an Android canvas (notification and shortcut bitmaps), [size] pixels square */
internal fun drawMudMark(canvas: android.graphics.Canvas, size: Float, color: Int) {
    val scale = size / 400f
    val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
    mudFacets.forEach { facet ->
        paint.color = color
        paint.alpha = (android.graphics.Color.alpha(color) * mudToneAlpha[facet.tone]).toInt()
        canvas.drawPath(facet.androidPath(scale), paint)
    }
}

// The small highlight facet, drawn on top in the theme's hover tone
private val mudHighlight = mudFacet(5, 185, 92, 212, 68, 208, 108)

private val mudToneAlpha = floatArrayOf(0.55f, 0.65f, 0.75f, 0.85f, 0.92f, 1f)

// Logo tones p0..p5 (darkest to lightest) plus the highlight, from the Mudrix themes
private class MudTones(val tones: List<Color>, val highlight: Color)

private val mudBaseTones = MudTones(
    listOf(0xFF4A301B, 0xFF644427, 0xFF7A5434, 0xFF8A6038, 0xFFA87B50, 0xFFCFA170).map { Color(it) },
    Color(0xFFE2BC8E),
)
private val mudParrotTones = MudTones(
    listOf(0xFF1E5128, 0xFF34743E, 0xFFA8201A, 0xFFD7412F, 0xFFE0A526, 0xFFF5D547).map { Color(it) },
    Color(0xFF79C183),
)
private val mudHallowTones = MudTones(
    listOf(0xFF111111, 0xFF2B1F3A, 0xFF4A2A78, 0xFF7A4BC0, 0xFFE65F00, 0xFFFF9D00).map { Color(it) },
    Color(0xFFFFB84D),
)

@Composable
fun WizardLogo(size: Dp = WZ.SizeAvatar.xl, modifier: Modifier = Modifier) {
    val prefs = LocalPrefs.current
    // Theme colours only when the themed app icon is on, so it matches the launcher icon
    val themeName = prefs.effectiveThemeName(isSystemInDarkTheme())
    val tones = when {
        !prefs.themedAppIcon -> mudBaseTones
        themeName == WZ.Theme.PARROT.label -> mudParrotTones
        themeName == WZ.Theme.HALLOW.label -> mudHallowTones
        else -> mudBaseTones
    }
    val label = tr("app.name")
    Canvas(modifier.size(size).semantics { contentDescription = label }) {
        val scale = this.size.width / 400f
        // A hairline stroke in the fill colour closes the seams between facets
        val seam = Stroke(width = 1.5f * scale, join = StrokeJoin.Round)
        mudFacets.forEach { facet ->
            val path = facet.path(scale)
            val fill = tones.tones[facet.tone]
            drawPath(path, fill)
            drawPath(path, fill, style = seam)
        }
        drawPath(mudHighlight.path(scale), tones.highlight)
    }
}

/** A filled capsule button */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    color: Color = theme.accent,
    /** Busy (joining, accepting): a spinner, at full strength though it can't be tapped */
    loading: Boolean = false,
) {
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .alpha(if (enabled || loading) 1f else 0.4f)
            .clip(CircleShape)
            .background(color)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(WZ.Space.space2), verticalAlignment = Alignment.CenterVertically) {
            if (loading) Spinner(size = WZ.SizeIcon.sm, color = theme.textOnAccent)
            Text(text, style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold), color = theme.textOnAccent)
        }
    }
}

/** A neutral capsule button; a non-default [color] (e.g. danger) tints it instead */
@Composable
fun SecondaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    color: Color = theme.control,
) {
    Box(
        modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .alpha(if (enabled) 1f else 0.4f)
            .clip(CircleShape)
            .background(if (color != theme.control) color.copy(alpha = 0.14f) else theme.fill)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = wizardFont(WZ.FontSize.lg, FontWeight.Medium), color = color)
    }
}

/** A rounded filled text field */
@Composable
fun WizardTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    password: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    singleLine: Boolean = true,
    enabled: Boolean = true,
    onSubmit: (() -> Unit)? = null,
) {
    TextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth().heightIn(min = WZ.Space.space11),
        placeholder = { Text(placeholder, color = theme.textMuted, style = wizardFont(WZ.FontSize.lg)) },
        textStyle = wizardFont(WZ.FontSize.lg).copy(color = theme.textPrimary),
        singleLine = singleLine,
        enabled = enabled,
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(
            keyboardType = if (password) KeyboardType.Password else keyboardType,
            autoCorrectEnabled = !password && keyboardType == KeyboardType.Text,
            imeAction = if (onSubmit != null) ImeAction.Done else if (singleLine) ImeAction.Next else ImeAction.Default,
        ),
        keyboardActions = KeyboardActions(onDone = { onSubmit?.invoke() }, onGo = { onSubmit?.invoke() }),
        colors = TextFieldDefaults.colors(
            focusedContainerColor = theme.fill,
            unfocusedContainerColor = theme.fill,
            disabledContainerColor = theme.fill,
            focusedIndicatorColor = theme.control,
            unfocusedIndicatorColor = theme.textMuted,
            disabledIndicatorColor = theme.textMuted.copy(alpha = 0.38f),
            cursorColor = theme.control,
        ),
    )
}

/** The radio button of a single-choice row (the row handles the tap) */
@Composable
fun RadioMark(selected: Boolean) {
    RadioButton(selected, onClick = null, colors = RadioButtonDefaults.colors(selectedColor = theme.accent, unselectedColor = theme.textMuted))
}

/** A Material search bar: a full pill with the search icon and a clear button */
@Composable
fun WizardSearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    keyboardType: KeyboardType = KeyboardType.Text,
    onSearch: (() -> Unit)? = null,
) {
    TextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.fillMaxWidth().heightIn(min = 56.dp),
        placeholder = { Text(placeholder, color = theme.textMuted, style = wizardFont(WZ.FontSize.lg), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { PhIcon("magnifying-glass", tint = theme.textSecondary) },
        trailingIcon = if (value.isNotEmpty()) ({
            Box(Modifier.clip(CircleShape).clickable { onValueChange("") }.padding(WZ.Space.space3)) {
                PhIcon("x", tint = theme.textSecondary, contentDescription = tr("common.clear"))
            }
        }) else null,
        textStyle = wizardFont(WZ.FontSize.lg).copy(color = theme.textPrimary),
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType, imeAction = ImeAction.Search, autoCorrectEnabled = false),
        keyboardActions = KeyboardActions(onSearch = { onSearch?.invoke() }),
        shape = CircleShape,
        colors = TextFieldDefaults.colors(
            focusedContainerColor = theme.fill,
            unfocusedContainerColor = theme.fill,
            focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent,
            cursorColor = theme.control,
        ),
    )
}

@Composable
fun LineDivider(text: String, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
        HorizontalDivider(Modifier.weight(1f), color = theme.border)
        Text(text, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        HorizontalDivider(Modifier.weight(1f), color = theme.border)
    }
}

/** Unread mentions: a red badge with their number */
@Composable
fun MentionBadge(count: Int, modifier: Modifier = Modifier) {
    Box(
        modifier
            .widthIn(min = WZ.Space.space6)
            .clip(CircleShape)
            .background(theme.danger)
            .padding(horizontal = WZ.Space.space3, vertical = 1.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(if (count > 99) "99+" else "$count", style = wizardFont(WZ.FontSize.xs, FontWeight.Bold), color = Color.White)
    }
}

/** A small round dot for unread state where a number doesn't fit: accent, or red when someone mentioned the user */
@Composable
fun UnreadDot(mention: Boolean = false, modifier: Modifier = Modifier) {
    Box(modifier.size(WZ.Space.space4).clip(CircleShape).background(if (mention) theme.danger else theme.accent))
}

/** A room's or a group's unread: a red badge with the mentions, else an accent dot when something is new */
@Composable
fun UnreadIndicator(unread: chat.mudrix.android.matrix.UnreadState, modifier: Modifier = Modifier) {
    when {
        unread.mention -> MentionBadge(unread.mentions, modifier)
        unread.unread -> UnreadDot(modifier = modifier)
    }
}

@Composable
fun SkeletonRow() {
    Row(
        Modifier.padding(vertical = WZ.Space.space3).shimmer(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        Box(Modifier.size(WZ.Space.space10).clip(CircleShape).background(theme.fill))
        Box(Modifier.size(WZ.SizeAvatar.xxl, WZ.Space.space5).clip(CircleShape).background(theme.fill))
    }
}

@Composable
fun Spinner(modifier: Modifier = Modifier, size: Dp = WZ.SizeIcon.lg, color: Color = theme.accent) {
    CircularProgressIndicator(modifier.size(size), color = color, strokeWidth = 2.dp)
}

/** Muted centred text for empty states and notes */
@Composable
fun Note(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.fillMaxWidth(),
        style = wizardFont(WZ.FontSize.sm),
        color = theme.textMuted,
        textAlign = TextAlign.Center,
    )
}

object CopyToast {
    /** What happened: something worked, something failed, or a plain remark */
    enum class Kind { success, error, note }

    var message by mutableStateOf<String?>(null)
        private set
    var kind by mutableStateOf(Kind.success)
        private set
    private var shownAt = 0L

    /** The windows that can show it, the topmost last: only that one does, not also the ones behind a sheet */
    internal val hosts = mutableStateListOf<Any>()

    fun show(text: String, kind: Kind = Kind.success) {
        this.kind = kind
        message = text
        shownAt = System.currentTimeMillis()
    }

    /** How long a message stays, in milliseconds: longer ones take longer to read */
    internal fun duration(text: String): Long = (text.length * 60L).coerceIn(1600L, 6000L)

    internal fun hideIfStale(at: Long) {
        if (shownAt == at) message = null
    }

    internal val stamp get() = shownAt
}

/** Marks the clipboard entries this app writes, so its own timer only ever clears its own secret */
private const val CLIP_LABEL = "Mudrix"

/** How long a secret may stay on the clipboard before it is cleared */
private const val SECRET_CLIP_LIFETIME_MS = 60_000L

/** Every copy replaces the previous one; an older timer must not clear a newer clip */
private var clipboardGeneration = 0

/**
 * Puts [text] on the clipboard. A secret is flagged [ClipDescription.EXTRA_IS_SENSITIVE] (so the
 * system can hide it from previews) and cleared after a minute, unless something else has been
 * copied since; a non-secret copy cancels that pending clear.
 */
fun copyToClipboard(text: String, message: String = L10n.format("common.copied"), sensitive: Boolean = false) {
    val clipboard = MudrixApplication.instance.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val clip = ClipData.newPlainText(CLIP_LABEL, text)
    if (sensitive) {
        clip.description.extras = PersistableBundle().apply {
            putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
        }
    }
    clipboard.setPrimaryClip(clip)
    val generation = ++clipboardGeneration
    if (sensitive) {
        Handler(Looper.getMainLooper()).postDelayed({ clearClipboardIfOurs(clipboard, generation) }, SECRET_CLIP_LIFETIME_MS)
    }
    CopyToast.show(message)
}

/** Clears the clipboard only if the clip is still the one this app wrote for [generation] */
private fun clearClipboardIfOurs(clipboard: ClipboardManager, generation: Int) {
    if (generation != clipboardGeneration) return
    val current = runCatching { clipboard.primaryClip }.getOrNull() ?: return
    if (current.description?.label?.toString() != CLIP_LABEL) return
    runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            clipboard.clearPrimaryClip()
        } else {
            clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
        }
    }
}

/** Shows the short messages of [CopyToast]. Every window (the app, each sheet and full-screen dialog) has one. */
@Composable
fun CopyToastView(modifier: Modifier = Modifier) {
    val message = CopyToast.message
    val stamp = CopyToast.stamp
    LaunchedEffect(message, stamp) {
        if (message != null) {
            delay(CopyToast.duration(message))
            CopyToast.hideIfStale(stamp)
        }
    }
    val host = remember { Any() }
    DisposableEffect(host) {
        CopyToast.hosts.add(host)
        onDispose { CopyToast.hosts.remove(host) }
    }
    // Kept while it slides away
    var shown by remember { mutableStateOf("") }
    if (message != null) shown = message
    val (icon, tint) = when (CopyToast.kind) {
        CopyToast.Kind.success -> "check-circle" to theme.success
        CopyToast.Kind.error -> "warning-circle" to theme.danger
        CopyToast.Kind.note -> "info" to theme.textMuted
    }
    AnimatedVisibility(message != null && CopyToast.hosts.lastOrNull() === host, modifier, enter = toastIn(), exit = toastOut()) {
        // A pill for one line, rounded corners once the text wraps
        Surface(
            Modifier.padding(horizontal = WZ.Space.space6).semantics { liveRegion = LiveRegionMode.Polite },
            shape = RoundedCornerShape(WZ.Space.space7),
            color = theme.bgTertiary,
            shadowElevation = 6.dp,
        ) {
            Row(
                Modifier.padding(horizontal = WZ.Space.space6, vertical = WZ.Space.space4),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
            ) {
                PhIcon(icon, PhWeight.fill, tint = tint)
                Text(
                    shown,
                    style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                    color = theme.textPrimary,
                    maxLines = 5,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
fun ConnectionBanner(modifier: Modifier = Modifier, visible: Boolean = true) {
    val session = LocalSession.current
    AnimatedVisibility(session.connectionLost && visible, modifier, enter = toastIn(), exit = toastOut()) {
        Row(
            Modifier
                .clip(CircleShape)
                .background(theme.warningColor)
                .heightIn(min = WZ.Space.space11)
                .padding(horizontal = WZ.Space.space6),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
        ) {
            Spinner(size = 14.dp, color = theme.textOnAccent)
            Text(tr("banner.offline"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textOnAccent)
        }
    }
}

/** A row in grouped settings-style lists */
@Composable
fun GroupedSection(
    header: String? = null,
    footer: String? = null,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Column(modifier.fillMaxWidth().padding(horizontal = WZ.Space.space6)) {
        if (header != null) {
            Text(
                header,
                Modifier.padding(start = WZ.Space.space5, bottom = WZ.Space.space3, top = WZ.Space.space6),
                style = wizardFont(WZ.FontSize.sm, FontWeight.SemiBold),
                color = theme.accent,
            )
        } else {
            Spacer(Modifier.height(WZ.Space.space6))
        }
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(WZ.Radius.xl)).background(theme.groupedRow)) {
            CompositionLocalProvider(LocalInGroupedSection provides true, content = content)
        }
        if (footer != null) {
            Text(
                footer,
                Modifier.padding(start = WZ.Space.space5, end = WZ.Space.space5, top = WZ.Space.space3),
                style = wizardFont(WZ.FontSize.sm),
                color = theme.textMuted,
            )
        }
    }
}

/** A tappable row inside a GroupedSection: optional icon, title, trailing content */
@Composable
fun GroupedRow(
    title: String,
    modifier: Modifier = Modifier,
    icon: String? = null,
    iconTint: Color? = null,
    subtitle: String? = null,
    titleColor: Color? = null,
    onClick: (() -> Unit)? = null,
    trailing: @Composable RowScope.() -> Unit = {},
) {
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        if (icon != null) PhIcon(icon, tint = iconTint ?: theme.textMuted, size = WZ.SizeIcon.lg)
        Column(Modifier.weight(1f)) {
            Text(title, style = wizardFont(WZ.FontSize.lg), color = titleColor ?: theme.textPrimary)
            if (subtitle != null) Text(subtitle, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        }
        trailing()
    }
}

/** One row of a grouped section that is a lazy list's items, so that a long one isn't laid out at once */
@Composable
fun GroupedLazyRow(first: Boolean, last: Boolean, content: @Composable () -> Unit) {
    val top = if (first) WZ.Radius.xl else 0.dp
    val bottom = if (last) WZ.Radius.xl else 0.dp
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = WZ.Space.space6)
            .clip(RoundedCornerShape(topStart = top, topEnd = top, bottomStart = bottom, bottomEnd = bottom))
            .background(theme.groupedRow),
    ) {
        CompositionLocalProvider(LocalInGroupedSection provides true) {
            if (!first) RowDivider()
            content()
        }
    }
}

@Composable
fun RowDivider() {
    if (LocalInGroupedSection.current) {
        Spacer(Modifier.fillMaxWidth().height(WZ.Space.space1).background(theme.groupedBackground))
    } else {
        HorizontalDivider(Modifier.padding(start = WZ.Space.space5), color = theme.border.copy(alpha = 0.5f))
    }
}

private val LocalInGroupedSection = staticCompositionLocalOf { false }

@Composable
fun WizardSwitch(checked: Boolean, onCheckedChange: (Boolean) -> Unit, enabled: Boolean = true, color: Color = theme.accent) {
    Switch(
        checked = checked,
        onCheckedChange = onCheckedChange,
        enabled = enabled,
        thumbContent = if (checked) {
            { PhIcon("check", PhWeight.bold, size = SwitchDefaults.IconSize, tint = color) }
        } else {
            null
        },
        colors = SwitchDefaults.colors(
            checkedTrackColor = color,
            checkedThumbColor = theme.textOnAccent,
            checkedIconColor = color,
            checkedBorderColor = Color.Transparent,
            uncheckedTrackColor = theme.fill,
            uncheckedThumbColor = theme.textMuted,
            uncheckedBorderColor = theme.textMuted,
            disabledCheckedTrackColor = color.copy(alpha = 0.38f),
            disabledCheckedThumbColor = theme.textOnAccent.copy(alpha = 0.8f),
            disabledCheckedBorderColor = Color.Transparent,
            disabledUncheckedTrackColor = theme.fill,
            disabledUncheckedThumbColor = theme.textMuted.copy(alpha = 0.38f),
            disabledUncheckedBorderColor = theme.textMuted.copy(alpha = 0.38f),
        ),
    )
}

/** The verification nudge at the top of the room list */
@Composable
fun VerificationBanner(onVerify: () -> Unit) {
    val session = LocalSession.current
    if (session.encryption?.deviceVerified != false || ConfirmChoice.bannerDismissed in session.confirmChoices) return
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(WZ.Radius.xl))
            .background(theme.fill)
            .clickable(onClick = onVerify)
            .padding(WZ.Space.space5),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        PhIcon("shield-warning", size = WZ.SizeIcon.lg, tint = theme.danger)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Text(tr("verification.session.title"), style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary)
            Text(tr("common.useAnotherDeviceOr"), style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        }
        Box(
            Modifier.touchTarget().size(WZ.Space.space9).clip(CircleShape).clickable { session.choose(ConfirmChoice.bannerDismissed) },
            contentAlignment = Alignment.Center,
        ) {
            PhIcon("x", size = WZ.SizeIcon.xs, tint = theme.textMuted, contentDescription = tr("common.dismiss"))
        }
    }
}

/** A segmented control, like iOS's segmented picker */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T> SegmentedPicker(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
    selectedColor: Color = theme.bgTertiary,
) {
    SingleChoiceSegmentedButtonRow(modifier) {
        options.forEachIndexed { index, (value, label) ->
            SegmentedButton(
                selected = selected == value,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
                colors = SegmentedButtonDefaults.colors(
                    activeContainerColor = selectedColor,
                    activeContentColor = theme.textPrimary,
                    inactiveContainerColor = theme.fill,
                    inactiveContentColor = theme.textPrimary,
                    activeBorderColor = theme.border,
                    inactiveBorderColor = theme.border,
                ),
                icon = {},
            ) {
                Text(label, style = wizardFont(WZ.FontSize.sm, FontWeight.Medium), maxLines = 1)
            }
        }
    }
}

/** Plain bordered chip, e.g. filters and tags */
@Composable
fun Chip(text: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {    Box(
        modifier
            .clip(CircleShape)
            .background(if (selected) theme.accent.copy(alpha = 0.14f) else Color.Transparent)
            .border(1.dp, if (selected) theme.accent else theme.border, CircleShape)
            .clickable(onClick = onClick)
            .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space3),
    ) {
        Text(text, style = wizardFont(WZ.FontSize.sm, FontWeight.Medium), color = if (selected) theme.accent else theme.textPrimary)
    }
}

/**
 * A row's time in a thread list: the web's relative labels while it is less than a week old, then the
 * date the date-format setting asks for (the device's own place in the preferences).
 */
internal fun timeAgoText(millis: Long, now: Long = System.currentTimeMillis()): String = when (val ago = DisplayFormats.timeAgo(millis, now)) {
    TimeAgo.Now -> L10n.format("time.justNow")
    is TimeAgo.Minutes -> L10n.plural("time.minutesAgo", ago.value.toInt(), ago.value.toInt())
    is TimeAgo.Hours -> L10n.plural("time.hoursAgo", ago.value.toInt(), ago.value.toInt())
    is TimeAgo.Days -> L10n.plural("time.daysAgo", ago.value.toInt(), ago.value.toInt())
    TimeAgo.Old -> Formats.abbreviatedDate(Instant.ofEpochMilli(millis))
}

/** An avatar with the small round badge the room list uses to say what it is: a room, a voice room or a space */
@Composable
fun TypeBadge(icon: String, weight: PhWeight = PhWeight.bold, active: Boolean = false, avatar: @Composable () -> Unit) {
    Box {
        avatar()
        Box(
            Modifier
                .align(Alignment.BottomEnd)
                .offset(WZ.Space.space2, WZ.Space.space2)
                .size(WZ.Space.space7)
                .clip(CircleShape)
                .background(theme.bgPrimary)
                .border(WZ.BorderWidth.thin, if (active) theme.success else theme.border, CircleShape),
            contentAlignment = Alignment.Center,
        ) { PhIcon(icon, weight, size = WZ.SizeIcon.xs, tint = if (active) theme.success else theme.textMuted) }
    }
}
