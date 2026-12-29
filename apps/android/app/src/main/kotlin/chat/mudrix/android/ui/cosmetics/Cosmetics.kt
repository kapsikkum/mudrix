package chat.mudrix.android.ui.cosmetics

import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import chat.mudrix.android.ui.rememberReducedMotion
import android.graphics.Bitmap
import android.graphics.drawable.Drawable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import chat.mudrix.android.LocalMedia
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.DotPresence
import chat.mudrix.android.matrix.ExtendedProfile
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.CosmeticStills
import chat.mudrix.android.matrix.ProfileStatus
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog.Cosmetics
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog.FrameArt
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog.Image as CosmeticImageSource
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog.NameplateArt
import chat.mudrix.android.ui.room.AnimatedDrawable
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.core.MudrixClient
import chat.mudrix.tokens.WZ

/** Other people's profiles, asked once per person for a few minutes (one request each) */
object ProfileCosmeticsCache {
    private const val TTL_MS = 5 * 60_000L
    private class Entry(val at: Long, val profile: ExtendedProfile)

    private val entries = ConcurrentHashMap<String, Entry>()
    private val pending = ConcurrentHashMap<String, Deferred<ExtendedProfile?>>()

    fun peek(userId: String): ExtendedProfile? = entries[userId]?.profile

    fun invalidate(userId: String) {
        entries.remove(userId)
    }

    suspend fun get(client: MudrixClient, userId: String): ExtendedProfile? {
        entries[userId]?.takeIf { System.currentTimeMillis() - it.at < TTL_MS }?.let { return it.profile }
        val request = CompletableDeferred<ExtendedProfile?>()
        val existing = pending.putIfAbsent(userId, request)
        if (existing != null) return existing.await()
        try {
            val value = runCatching { client.profileFields(userId) }.getOrNull()?.let(ProfileFields::parse) ?: ExtendedProfile()
            entries[userId] = Entry(System.currentTimeMillis(), value)
            request.complete(value)
            return value
        } catch (error: Throwable) {
            request.complete(null)
            throw error
        } finally {
            pending.remove(userId)
        }
    }
}

/** Other people's presence, cached briefly and deduplicated so a list does not spam the homeserver */
object PresenceCache {
    private const val TTL_MS = 60_000L
    private class Entry(val at: Long, val state: String?)

    private val entries = ConcurrentHashMap<String, Entry>()
    private val pending = ConcurrentHashMap<String, Deferred<String?>>()

    fun reset() {
        entries.clear()
        pending.clear()
    }

    suspend fun get(client: MudrixClient, userId: String): String? {
        entries[userId]?.takeIf { System.currentTimeMillis() - it.at < TTL_MS }?.let { return it.state }
        val request = CompletableDeferred<String?>()
        val existing = pending.putIfAbsent(userId, request)
        if (existing != null) return existing.await()
        try {
            val state = runCatching { client.presence(userId) }.getOrNull()?.state?.name
            entries[userId] = Entry(System.currentTimeMillis(), state)
            request.complete(state)
            return state
        } catch (error: Throwable) {
            request.complete(null)
            throw error
        } finally {
            pending.remove(userId)
        }
    }
}

/** The presence a row should show for `userId`, or null while it is unknown or presence is off */
@Composable
fun rememberPresence(userId: String?): String? {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    var presence by remember(userId) { mutableStateOf<String?>(null) }
    LaunchedEffect(userId, session.client, prefs.showPresenceDots) {
        val client = session.client
        presence =
            if (userId != null && client != null && prefs.showPresenceDots) {
                PresenceCache.get(client, userId)
            } else {
                null
            }
    }
    return presence
}

/** "🎮 Playing Game" or "🎧 Listening to Song by Band", for a status line under a name */
fun activityLine(activity: chat.mudrix.android.matrix.ProfileActivity): String {
    val text = when {
        activity.type == "playing" -> chat.mudrix.android.ui.L10n.format("profile.activity.playing", activity.name)
        activity.details.isNotEmpty() -> chat.mudrix.android.ui.L10n.format("profile.activity.listeningBy", activity.name, activity.details)
        else -> chat.mudrix.android.ui.L10n.format("profile.activity.listening", activity.name)
    }
    return (if (activity.type == "playing") "🎮 " else "🎧 ") + text
}

/** A profile resolved against the shipped art and the viewer's choice to show pack cosmetics */
@Composable
fun resolveCosmetics(profile: ExtendedProfile?): Cosmetics? {
    val context = LocalContext.current
    val prefs = LocalPrefs.current
    val showPacks = prefs.showCosmeticPacks
    return remember(profile, showPacks) {
        profile?.let { CosmeticCatalog.resolve(context, it, showPacks).takeIf { cosmetics -> !cosmetics.isEmpty } }
    }
}

/** A person's cosmetics, loading in the background; null until known (or when they have none to show) */
@Composable
fun rememberCosmetics(userId: String?): Cosmetics? {
    val session = LocalSession.current
    var profile by remember(userId) { mutableStateOf(userId?.let(ProfileCosmeticsCache::peek)) }
    LaunchedEffect(userId, session.client) {
        val client = session.client ?: return@LaunchedEffect
        if (userId != null) profile = ProfileCosmeticsCache.get(client, userId)
    }
    return resolveCosmetics(profile)
}

/** An avatar with the person's decoration around it, and their presence dot when one is shown */
@Composable
fun CosmeticAvatar(
    userId: String?,
    name: String,
    url: String?,
    size: Dp,
    modifier: Modifier = Modifier,
    animateDecoration: Boolean = false,
    presence: String? = null,
) = CosmeticAvatarOf(rememberCosmetics(userId), userId, name, url, size, modifier, animateDecoration, presence)

/** [CosmeticAvatar] for cosmetics that are already known */
@Composable
fun CosmeticAvatarOf(
    cosmetics: CosmeticCatalog.Cosmetics?,
    userId: String?,
    name: String,
    url: String?,
    size: Dp,
    modifier: Modifier = Modifier,
    animateDecoration: Boolean = false,
    presence: String? = null,
) {
    val prefs = LocalPrefs.current
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        Avatar(name, url, size, id = userId)
        DecorationOverlay(cosmetics?.decoration, size, animateDecoration)
        if (prefs.showPresenceDots) {
            CosmeticStatusDot(cosmetics?.status, size, Modifier.align(Alignment.BottomEnd), presence)
        }
    }
}

/** The status-mode presence dot for a loaded profile, drawn only while presence dots are on */
@Composable
fun CosmeticStatusDot(status: ProfileStatus?, size: Dp, modifier: Modifier = Modifier, presence: String? = null) {
    if (!LocalPrefs.current.showPresenceDots) return
    PresenceDot(ProfileFields.effectiveDotPresence(presence, ProfileFields.activeStatus(status)?.mode), size, modifier)
}

/** The presence dot on an avatar's corner, with the app's own colours */
@Composable
fun PresenceDot(dot: DotPresence?, size: Dp, modifier: Modifier = Modifier) {
    val color = when (dot) {
        DotPresence.online -> theme.presenceOnline
        DotPresence.unavailable -> theme.presenceAway
        DotPresence.offline -> theme.presenceOffline
        DotPresence.dnd -> theme.presenceBusy
        null -> return
    }
    val diameter = (size * 0.3f).coerceAtMost(12.dp)
    Box(
        modifier
            .size(diameter)
            .clip(CircleShape)
            // The ring is the page's own background, so the dot separates from avatar art behind it
            .background(theme.bgPrimary)
            .padding(diameter / 6f)
            .clip(CircleShape)
            .background(color),
    )
}

/**
 * The picture of a cosmetic, through the app's authenticated media loading; animated pictures play when asked.
 * A [forTile] picture is one of a choice: it shows a small progress indicator while it loads, and when its still is
 * empty (many animations start on an empty first frame) it plays the real file instead.
 */
@Composable
fun CosmeticImage(
    image: CosmeticImageSource?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Fit,
    animate: Boolean = false,
    width: Int = ART_WIDTH,
    forTile: Boolean = false,
    alignment: Alignment = Alignment.Center,
) {
    val media = LocalMedia.current
    val prefs = LocalPrefs.current
    val reduceMotion = rememberReducedMotion()
    var drawable by remember(image, animate) { mutableStateOf<Drawable?>(null) }
    var settled by remember(image, animate, width) { mutableStateOf(false) }
    var bitmap by remember(image, width) {
        mutableStateOf((image as? CosmeticImageSource.Asset)?.path?.let { CosmeticArt.cached(it, width) })
    }
    LaunchedEffect(image, animate, media, reduceMotion) {
        when (image) {
            is CosmeticImageSource.Asset -> {
                if (bitmap == null) bitmap = CosmeticArt.bitmap(image.path, width)
                settled = true
            }
            is CosmeticImageSource.Media -> if (media != null) {
                val file = JsonObject(mapOf("url" to JsonPrimitive(image.mxc)))
                if (animate && !reduceMotion) {
                    drawable = media.animated(file)
                    (drawable as? android.graphics.drawable.AnimatedImageDrawable)?.start()
                }
                if (drawable == null) bitmap = media.thumbnail(image.mxc, width)
                if (forTile && drawable == null && !reduceMotion && bitmap?.isBlank() == true) {
                    drawable = media.animated(file)
                    (drawable as? android.graphics.drawable.AnimatedImageDrawable)?.start()
                }
                settled = true
            }
            is CosmeticImageSource.Builtin, null -> settled = true
        }
    }
    when {
        image is CosmeticImageSource.Builtin -> BuiltinEffect(image.id, modifier, animate = false)
        drawable != null -> {
            val picture = drawable!!
            // A still that only fills the width takes the height that goes with it; a view needs to be told
            val sized = if (contentScale == ContentScale.FillWidth && picture.intrinsicWidth > 0 && picture.intrinsicHeight > 0) {
                modifier.aspectRatio(picture.intrinsicWidth.toFloat() / picture.intrinsicHeight)
            } else {
                modifier
            }
            AnimatedDrawable(picture, fit = true, modifier = sized, contentScale = contentScale, alignment = alignment)
        }
        bitmap != null -> Image(bitmap!!.asImageBitmap(), null, modifier, alignment, contentScale)
        forTile && image != null && !settled -> Box(modifier, contentAlignment = Alignment.Center) { Spinner(size = WZ.SizeIcon.sm) }
    }
}

/** Whether nothing can be seen in the picture; a bitmap that cannot be read counts as seen */
private fun Bitmap.isBlank(): Boolean {
    if (!hasAlpha()) return false
    return runCatching {
        val side = 24
        val pixels = IntArray(side * side)
        Bitmap.createScaledBitmap(this, side, side, true).getPixels(pixels, 0, side, 0, 0, side, side)
        CosmeticStills.isBlank(pixels)
    }.getOrDefault(false)
}

/**
 * The decoration art, 120% of the avatar and centred on it (the web's `.decoration`: 120%, centred with translate).
 * It sits in an avatar-sized box, so the caller's layout is the avatar's and the art may reach past that box.
 */
@Composable
fun DecorationOverlay(image: CosmeticImageSource?, size: Dp, animate: Boolean = false, forTile: Boolean = false) {
    if (image == null) return
    val px = with(LocalDensity.current) { (size * DECORATION_SCALE).roundToPx() }
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        CosmeticImage(image, Modifier.requiredSize(size * DECORATION_SCALE), animate = animate, width = px, forTile = forTile)
    }
}

private const val DECORATION_SCALE = 1.2f
private const val ART_WIDTH = 720

/**
 * Content on top of a nameplate: its art fills the box and fades in from the left, like on the web.
 * A [fullBleed] plate is a list row's card: the art covers the whole card and one horizontal scrim
 * keeps the left half readable, so the right half shows the artwork at full strength.
 */
@Composable
fun NameplateBox(
    nameplate: NameplateArt?,
    modifier: Modifier = Modifier,
    fullBleed: Boolean = false,
    shape: Shape = RectangleShape,
    animate: Boolean = true,
    artWidth: Int = ART_WIDTH,
    forTile: Boolean = false,
    content: @Composable BoxScope.() -> Unit,
) {
    val tint = numberList(CosmeticCatalog.PALETTES[nameplate?.palette] ?: "0, 0, 0").let { Color(it[0] / 255f, it[1] / 255f, it[2] / 255f) }
    val tintBrush = Brush.horizontalGradient(listOf(tint.copy(alpha = 0.2f), tint.copy(alpha = 0.55f)))
    Box(modifier) {
        if (nameplate != null) {
            // Only the art is clipped: an avatar decoration may reach over the card's edge
            Box(Modifier.matchParentSize().clip(shape).then(if (fullBleed) Modifier else Modifier.background(tintBrush))) {
                // The art fades out by its own alpha. A solid scrim over it would leave dark hairlines at the rounded corners
                Box(
                    Modifier
                        .matchParentSize()
                        .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                        .drawWithContent {
                            drawContent()
                            val mask = if (fullBleed) {
                                Brush.horizontalGradient(0.48f to Color.Transparent, 0.80f to Color.Black)
                            } else {
                                Brush.horizontalGradient(0f to Color.Transparent, 0.55f to Color.Black)
                            }
                            drawRect(mask, blendMode = BlendMode.DstIn)
                        },
                ) {
                    if (fullBleed) Box(Modifier.matchParentSize().background(tintBrush))
                    CosmeticImage(nameplate.image, Modifier.matchParentSize(), contentScale = ContentScale.Crop, animate = animate, width = artWidth, forTile = forTile, alignment = Alignment.CenterEnd)
                    if (fullBleed) {
                        // A quiet dim that carries a long name's last characters over a bright patch of art
                        Box(
                            Modifier.matchParentSize().background(
                                Brush.horizontalGradient(
                                    0f to Color.Black.copy(alpha = 0.30f),
                                    0.66f to Color.Black.copy(alpha = 0.30f),
                                    1f to Color.Transparent,
                                ),
                            ),
                        )
                    }
                }
            }
        }
        content()
    }
}

private fun numberList(rgb: String): List<Float> =
    rgb.split(',').mapNotNull { it.trim().toFloatOrNull() }.let { if (it.size == 3) it else listOf(0f, 0f, 0f) }

/** Content inside a profile frame: the back pieces behind it, the top and bottom ones over its edges */
@Composable
fun FrameBox(
    pieces: List<FrameArt>,
    modifier: Modifier = Modifier,
    animate: Boolean = true,
    artWidth: Int = ART_WIDTH,
    forTile: Boolean = false,
    content: @Composable BoxScope.() -> Unit,
) {
    Box(modifier) {
        pieces.filter { it.layer == "back" }.forEach { piece(it, animate, artWidth, forTile) }
        content()
        pieces.filter { it.layer != "back" }.forEach { piece(it, animate, artWidth, forTile) }
    }
}

@Composable
private fun BoxScope.piece(piece: FrameArt, animate: Boolean, artWidth: Int, forTile: Boolean) {
    val alignment = when (piece.pos) {
        "top" -> Alignment.TopCenter
        "bottom" -> Alignment.BottomCenter
        else -> Alignment.Center
    }
    val fit = if (piece.pos == "center") Modifier.matchParentSize() else Modifier.fillMaxWidth().align(alignment)
    CosmeticImage(piece.image, fit, contentScale = if (piece.pos == "center") ContentScale.FillBounds else ContentScale.FillWidth, animate = animate, width = artWidth, forTile = forTile)
}

/** How long a pack effect's intro plays before its loop, when the intro cannot say */
private const val INTRO_MS = 3000L

/** The intro a pack effect opens with, looked up among the packs this account can see */
@Composable
fun rememberEffectIntro(effect: CosmeticImageSource?): String? {
    val session = LocalSession.current
    val mxc = (effect as? CosmeticImageSource.Media)?.mxc
    var intro by remember(mxc) { mutableStateOf<String?>(null) }
    LaunchedEffect(mxc, session.client) {
        intro = mxc?.let { chat.mudrix.android.matrix.CosmeticPackStore.effectIntro(session, it) }
    }
    return intro
}

/** A profile effect as an overlay: a built-in particle effect, or a pack effect with its intro */
@Composable
fun EffectOverlay(effect: CosmeticImageSource?, intro: String?, modifier: Modifier = Modifier) {
    if (effect is CosmeticImageSource.Builtin) {
        BuiltinEffect(effect.id, modifier)
        return
    }
    val media = effect as? CosmeticImageSource.Media ?: return
    val introMedia = intro?.let(CosmeticImageSource::Media)
    var introDone by remember(media.mxc) { mutableStateOf(introMedia == null) }
    LaunchedEffect(media.mxc, introMedia) {
        if (introMedia != null) {
            delay(INTRO_MS)
            introDone = true
        }
    }
    val source = if (introDone) media else introMedia ?: media
    CosmeticImage(source, modifier, contentScale = ContentScale.Crop, animate = true, alignment = Alignment.TopCenter)
}
