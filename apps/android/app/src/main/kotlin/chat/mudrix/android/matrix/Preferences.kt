package chat.mudrix.android.matrix

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.os.LocaleListCompat
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import chat.mudrix.android.R
import chat.mudrix.android.media.LinkEmbedMode
import chat.mudrix.android.media.LinkEmbedService
import chat.mudrix.android.media.VideoPlan
import chat.mudrix.android.matrix.rtc.NoiseFilterMode
import chat.mudrix.android.ui.theme.CustomTheme
import chat.mudrix.android.ui.theme.CustomThemes
import chat.mudrix.android.ui.theme.Themes

enum class MessageLayout { modern, classic, compact }
/** The mobile shell: the space rail, or the earlier bottom pill navigation */
enum class NavigationStyle { rail, classic }
enum class Density { compact, default, spacious }

/**
 * The chat list row's sizes at each density, shared by Android and iOS (#416): one standard
 * height for DMs, group chats and rooms, with or without nameplates. A row is at least
 * [minHeight] tall — the avatar plus the row padding at that density — and grows past it when
 * larger text needs the room, so nothing is ever clipped down to the standard size.
 * At the default density that is a 56dp row, before the list's small inter-row gap.
 */
object RoomRowMetrics {
    fun avatarSize(density: Density): Dp = when (density) {
        Density.compact -> 32.dp
        Density.default -> 44.dp
        Density.spacious -> 52.dp
    }

    fun rowPadding(density: Density): Dp = when (density) {
        Density.compact -> 6.dp
        Density.default -> 6.dp
        Density.spacious -> 12.dp
    }

    fun minHeight(density: Density): Dp = avatarSize(density) + rowPadding(density) * 2
}
enum class ReducedMotion { system, on, off }
/** What avatars of people without a picture show: the Mudrix logo or the name's first letter (rooms always show a letter) */
enum class AvatarPlaceholderStyle { logo, letter }

/** Which online status to send when presence is shared: follow the app, or always online, away or invisible (offline) */
enum class PresenceChoice {
    auto, online, away, invisible;

    /** What to tell the server; sharing off always reads as offline */
    fun presence(shared: Boolean): chat.mudrix.core.Presence = when {
        !shared || this == invisible -> chat.mudrix.core.Presence.offline
        this == away -> chat.mudrix.core.Presence.unavailable
        else -> chat.mudrix.core.Presence.online
    }
}
enum class MediaVisibility { always, private, never }

/** Which rooms get the homeserver's link previews attached to sent messages (MSC4095) */
enum class LinkPreviews { off, unencrypted, all }

private const val MAX_RECENT_SEARCHES = 8

/** The recent searches with `query` as the newest. A single character isn't worth keeping. */
internal fun withRecentSearch(terms: List<String>, query: String): List<String> {
    val term = query.trim()
    if (term.length < 2) return terms
    return (listOf(term) + terms.filterNot { it.equals(term, ignoreCase = true) }).take(MAX_RECENT_SEARCHES)
}

/** An enum whose synced value is not its Kotlin name (`12h` cannot be one) */
interface JsonName {
    val json: String
}

enum class TimeFormat(override val json: String) : JsonName { auto("auto"), h12("12h"), h24("24h") }
enum class DateFormatStyle(override val json: String) : JsonName { long("long"), dmy("dmy"), mdy("mdy"), ymd("ymd") }
enum class EmojiOnlySize(override val json: String) : JsonName { normal("normal"), large("large"), jumbo("jumbo") }

/** Videos sent as they are, shrunk to fit a size (smart), or shrunk to one fixed resolution */
enum class VideoUploadMode { original, smart, fixed }

/** Short side, in pixels, a fixed-resolution upload is scaled to */
enum class VideoUploadHeight(override val json: String, val pixels: Int) : JsonName { p1080("1080", 1080), p720("720", 720), p480("480", 480) }

/** Size a smart upload aims for, in MB, or whatever the server allows */
enum class VideoUploadTarget(override val json: String, val megabytes: Int?) : JsonName {
    mb25("25", 25), mb50("50", 50), mb100("100", 100), server("server", null)
}

/** Videos smaller than this many MB are never re-encoded */
enum class VideoUploadMinSize(override val json: String, val megabytes: Int) : JsonName {
    mb10("10", 10), mb25("25", 25), mb50("50", 50), mb100("100", 100)
}

/** Longest side, in pixels, bigger photos are scaled down to before sending; null keeps them */
enum class PhotoUploadSize(override val json: String, val maxSide: Int?) : JsonName {
    original("original", null), px2560("2560", 2560), px1920("1920", 1920), px1280("1280", 1280)
}

/** YouTube link embeds: asked once, then on (cards that can play) or off (no embed at all) */
enum class YouTubeEmbeds { ask, on, off }

/** What the room screen draws behind the messages: the theme's plain colour, a pattern, or a photo */
enum class ChatBackgroundStyle { default, pattern, photo }

/** Streamer mode: hide private details always, or only while this device shares its screen */
enum class StreamerMode(override val json: String) : JsonName { off("off"), on("on"), auto("auto") }

/**
 * Settings on this device. Most of them sync with the other Mudrix apps through account data
 * ([SettingsSync]): a setting with a [Codec] is part of the synced event under that key.
 */
class AppPreferences(context: Context) {
    private val defaults = context.getSharedPreferences("preferences", Context.MODE_PRIVATE)
    private val filesDir = context.filesDir

    /** The display languages, in the order of the picker: the files in `packages/i18n/locales` (npm run i18n) */
    val languages: List<String> = context.resources.getStringArray(R.array.app_languages).toList()

    /** How one synced setting is read from and written to the settings event */
    private class Codec<T>(val key: String, val toJson: (T) -> JsonElement?, val fromJson: (JsonElement) -> T?, val topLevel: Boolean = false)

    private class Synced(val read: () -> JsonElement?, val normalise: (JsonElement) -> JsonElement?, val apply: (JsonElement) -> Boolean)

    private val syncedPreferences = LinkedHashMap<String, Synced>()
    private val syncedTopLevel = LinkedHashMap<String, Synced>()

    /** Called after a synced setting changed on this device */
    var onSyncedSettingsChange: (() -> Unit)? = null

    // "theme.device" is where this app kept the theme before it followed the web's settings: "system" or a theme id
    private val earlierTheme = defaults.getString("theme.device", null)

    /** The chosen theme: a built-in theme's name or `custom:<id>` */
    var theme by pref(
        defaults.getString("theme", null)
            ?: Themes.builtin.firstOrNull { it.name.equals(earlierTheme, ignoreCase = true) }?.label
            ?: Themes.defaultName,
        themeCodec("theme", topLevel = true),
    ) { putString("theme", it) }

    /** Themes the user made; chosen as `custom:<id>` */
    var customThemes by pref(
        defaults.getString("customThemes", null)?.let { runCatching { CustomThemes.sanitize(Json.parseToJsonElement(it)) }.getOrNull() }.orEmpty(),
        Codec<List<CustomTheme>>(
            "customThemes",
            { CustomThemes.toJson(it) },
            { json -> (json as? JsonArray)?.let(CustomThemes::sanitize) },
            topLevel = true,
        ),
    ) { putString("customThemes", CustomThemes.toJson(it).toString()) }

    /** Switch between the two themes below when the system changes between light and dark (the default until a theme is picked) */
    var followSystemTheme by pref(
        defaults.getBoolean("followSystemTheme", earlierTheme == null || earlierTheme == "system"),
        boolCodec("followSystemTheme"),
    ) { putBoolean("followSystemTheme", it) }
    var systemDarkTheme by pref(defaults.getString("systemDarkTheme", null) ?: Themes.defaultName, themeCodec("systemDarkTheme")) { putString("systemDarkTheme", it) }
    var systemLightTheme by pref(defaults.getString("systemLightTheme", null) ?: Themes.defaultLightName, themeCodec("systemLightTheme")) { putString("systemLightTheme", it) }

    // The main layout comes from the account (the web's desktop layout); this device is a phone, so its own
    // choice is the phone layout, and until one is made it follows the main one
    private var mainMessageLayout by pref(defaults.getString("messageLayout.main", "modern") ?: "modern", stringCodec("messageLayout", LAYOUTS, topLevel = true)) {
        putString("messageLayout.main", it)
    }

    // "messageLayout" is where this device's own choice was kept before the phone layout existed
    private var phoneMessageLayout by pref(
        (defaults.getString("messageLayoutMobile", null) ?: defaults.getString("messageLayout", null))?.takeIf { it in LAYOUTS },
        nullableStringCodec("messageLayoutMobile", LAYOUTS),
    ) { if (it == null) remove("messageLayoutMobile") else putString("messageLayoutMobile", it) }
    var messageLayout: MessageLayout
        get() = when (phoneMessageLayout ?: mainMessageLayout) {
            "classic" -> MessageLayout.classic
            "compact" -> MessageLayout.compact
            else -> MessageLayout.modern
        }
        set(value) {
            phoneMessageLayout = value.name
        }

    // Absent until chosen, then synced like the main message layout; a rail is the default
    private var phoneNavigationStyle by pref(
        defaults.getString("navigationStyle", null)?.takeIf { it in NAVIGATION_STYLES },
        nullableStringCodec("navigationStyle", NAVIGATION_STYLES),
    ) { if (it == null) remove("navigationStyle") else putString("navigationStyle", it) }
    var navigationStyle: NavigationStyle
        get() = if (phoneNavigationStyle == NavigationStyle.classic.name) NavigationStyle.classic else NavigationStyle.rail
        set(value) {
            phoneNavigationStyle = value.name
        }

    /** Bubble layout: your own messages sit on the right; off puts them on the left like everyone else's */
    var alignOwnRight by pref(defaults.getBoolean("alignOwnRight", true), boolCodec("alignOwnRight")) { putBoolean("alignOwnRight", it) }
    var chatFontSize by pref(defaults.getFloat("chatFontSize", DEFAULT_CHAT_FONT_SIZE), numberCodec("chatFontSize", 8f..40f)) { putFloat("chatFontSize", it) }
    var chatDensity by pref(enumPref("chatDensity", Density.default), enumCodec<Density>("chatDensity")) { putString("chatDensity", it.name) }
    var uiDensity by pref(enumPref("uiDensity", Density.default), enumCodec<Density>("uiDensity")) { putString("uiDensity", it.name) }
    var colorUsernames by pref(defaults.getBoolean("colorUsernames", true), boolCodec("colorUsernames")) { putBoolean("colorUsernames", it) }
    var prettifyLinks by pref(defaults.getBoolean("prettifyLinks", false), boolCodec("prettifyLinks")) { putBoolean("prettifyLinks", it) }
    /** Show images sent together as one gallery; off shows every image as its own message */
    var groupImages by pref(defaults.getBoolean("groupImages", true), boolCodec("groupImages")) { putBoolean("groupImages", it) }
    /** Send pictures and videos picked together as one gallery message; the last choice, kept on this device */
    var sendAsGallery by pref(defaults.getBoolean("sendAsGallery", false)) { putBoolean("sendAsGallery", it) }
    var threadSort by pref(enumPref("threadSort", ThreadSort.activity)) { putString("threadSort", it.name) }
    var themedAppIcon by pref(defaults.getBoolean("themedAppIcon", false), boolCodec("themedAppIcon")) { putBoolean("themedAppIcon", it) }
    var showRoomAvatars by pref(defaults.getBoolean("showRoomAvatars", true), boolCodec("showRoomAvatars")) { putBoolean("showRoomAvatars", it) }
    var avatarPlaceholder by pref(enumPref("avatarPlaceholder", AvatarPlaceholderStyle.logo), avatarPlaceholderCodec()) {
        putString("avatarPlaceholder", it.name)
    }
    /** Sub-space headers in a space's room list show the sub-space's avatar */
    var showSpaceAvatars by pref(defaults.getBoolean("showSpaceAvatars", false), boolCodec("showSpaceAvatars")) { putBoolean("showSpaceAvatars", it) }
    /** List direct chats in Home instead of a DMs tab (Classic navigation; the Modern Home pane always has them) */
    var mergeHomeAndDms by pref(defaults.getBoolean("mergeHomeAndDms", false), boolCodec("mergeHomeAndDms")) { putBoolean("mergeHomeAndDms", it) }
    /** Start in the chat that was open last instead of the list; this device only, like the chat itself */
    var openLastChat by pref(defaults.getBoolean("openLastChat", false)) { putBoolean("openLastChat", it) }
    var reducedMotion by pref(enumPref("reducedMotion", ReducedMotion.system), enumCodec<ReducedMotion>("reducedMotion")) { putString("reducedMotion", it.name) }
    /** Kept on this device only: animations cost battery and data, which matters on a phone and not on a desktop */
    var autoplayGifs by pref(defaults.getBoolean("autoplayGifs", true)) { putBoolean("autoplayGifs", it) }
    var typingIndicators by pref(defaults.getBoolean("typingIndicators", true), boolCodec("typingIndicators")) { putBoolean("typingIndicators", it) }
    var sendReadReceipts by pref(defaults.getBoolean("sendReadReceipts", true), boolCodec("sendReadReceipts")) { putBoolean("sendReadReceipts", it) }
    var mediaVisibility by pref(enumPref("mediaVisibility", MediaVisibility.always), enumCodec<MediaVisibility>("mediaVisibility")) {
        putString("mediaVisibility", it.name)
    }
    var inviteAvatars by pref(defaults.getBoolean("inviteAvatars", true), boolCodec("inviteAvatars")) {
        putBoolean("inviteAvatars", it)
    }
    var linkPreviews by pref(enumPref("linkPreviews", LinkPreviews.unencrypted), enumCodec<LinkPreviews>("linkPreviews")) {
        putString("linkPreviews", it.name)
    }
    var videoUploadMode by pref(enumPref("videoUploadMode", VideoUploadMode.original), enumCodec<VideoUploadMode>("videoUploadMode")) {
        putString("videoUploadMode", it.name)
    }
    var videoUploadHeight by pref(
        jsonEnumPref("videoUploadHeight", VideoUploadHeight.entries, VideoUploadHeight.p720),
        jsonEnumCodec("videoUploadHeight", VideoUploadHeight.entries),
    ) { putString("videoUploadHeight", it.json) }
    var videoUploadTarget by pref(
        jsonEnumPref("videoUploadTarget", VideoUploadTarget.entries, VideoUploadTarget.mb50),
        jsonEnumCodec("videoUploadTarget", VideoUploadTarget.entries),
    ) { putString("videoUploadTarget", it.json) }
    var videoUploadMinSize by pref(
        jsonEnumPref("videoUploadMinSize", VideoUploadMinSize.entries, VideoUploadMinSize.mb25),
        jsonEnumCodec("videoUploadMinSize", VideoUploadMinSize.entries),
    ) { putString("videoUploadMinSize", it.json) }
    var photoStripMetadata by pref(defaults.getBoolean("photoStripMetadata", false), boolCodec("photoStripMetadata")) { putBoolean("photoStripMetadata", it) }
    var photoUploadSize by pref(
        jsonEnumPref("photoUploadSize", PhotoUploadSize.entries, PhotoUploadSize.original),
        jsonEnumCodec("photoUploadSize", PhotoUploadSize.entries),
    ) { putString("photoUploadSize", it.json) }
    var youtubeEmbeds by pref(enumPref("youtubeEmbeds", YouTubeEmbeds.ask), enumCodec<YouTubeEmbeds>("youtubeEmbeds")) { putString("youtubeEmbeds", it.name) }
    var spotifyCards by pref(enumPref("spotifyCards", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("spotifyCards")) { putString("spotifyCards", it.name) }
    var xEmbeds by pref(enumPref("xEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("xEmbeds")) { putString("xEmbeds", it.name) }
    var instagramEmbeds by pref(enumPref("instagramEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("instagramEmbeds")) { putString("instagramEmbeds", it.name) }
    var tiktokEmbeds by pref(enumPref("tiktokEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("tiktokEmbeds")) { putString("tiktokEmbeds", it.name) }
    var redditEmbeds by pref(enumPref("redditEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("redditEmbeds")) { putString("redditEmbeds", it.name) }
    var facebookEmbeds by pref(enumPref("facebookEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("facebookEmbeds")) { putString("facebookEmbeds", it.name) }
    var threadsEmbeds by pref(enumPref("threadsEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("threadsEmbeds")) { putString("threadsEmbeds", it.name) }
    var blueskyEmbeds by pref(enumPref("blueskyEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("blueskyEmbeds")) { putString("blueskyEmbeds", it.name) }
    var mastodonEmbeds by pref(enumPref("mastodonEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("mastodonEmbeds")) { putString("mastodonEmbeds", it.name) }
    var pinterestEmbeds by pref(enumPref("pinterestEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("pinterestEmbeds")) { putString("pinterestEmbeds", it.name) }
    var linkedinEmbeds by pref(enumPref("linkedinEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("linkedinEmbeds")) { putString("linkedinEmbeds", it.name) }
    var tumblrEmbeds by pref(enumPref("tumblrEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("tumblrEmbeds")) { putString("tumblrEmbeds", it.name) }
    var makerworldEmbeds by pref(enumPref("makerworldEmbeds", LinkEmbedMode.ask), enumCodec<LinkEmbedMode>("makerworldEmbeds")) { putString("makerworldEmbeds", it.name) }
    var timeFormat by pref(jsonEnumPref("timeFormat", TimeFormat.entries, TimeFormat.auto), jsonEnumCodec("timeFormat", TimeFormat.entries)) {
        putString("timeFormat", it.json)
    }
    var dateFormat by pref(jsonEnumPref("dateFormat", DateFormatStyle.entries, DateFormatStyle.long), jsonEnumCodec("dateFormat", DateFormatStyle.entries)) {
        putString("dateFormat", it.json)
    }
    var emojiOnlySize by pref(jsonEnumPref("emojiOnlySize", EmojiOnlySize.entries, EmojiOnlySize.large), jsonEnumCodec("emojiOnlySize", EmojiOnlySize.entries)) {
        putString("emojiOnlySize", it.json)
    }
    var emoticonsToEmoji by pref(defaults.getBoolean("emoticonsToEmoji", true), boolCodec("emoticonsToEmoji")) { putBoolean("emoticonsToEmoji", it) }

    // Whether this device is being streamed is a fact about this device, so it is not synced
    var streamerMode by pref(jsonEnumPref("streamerMode", StreamerMode.entries, StreamerMode.auto)) { putString("streamerMode", it.json) }
    // Whether this device's screen may be captured is a fact about this device too, so it is not synced either
    var blockScreenCapture by pref(defaults.getBoolean("blockScreenCapture", false)) { putBoolean("blockScreenCapture", it) }

    var showPresence by pref(defaults.getBoolean("showPresence", false), boolCodec("showPresence")) { putBoolean("showPresence", it) }
    /** Whether presence dots show on avatars, anyone's; sharing presence is [showPresence]'s job (the web's `showPresenceDots`) */
    var showPresenceDots by pref(defaults.getBoolean("showPresenceDots", true), boolCodec("showPresenceDots")) { putBoolean("showPresenceDots", it) }
    var notificationSounds by pref(defaults.getBoolean("notificationSounds", true), boolCodec("notificationSounds")) { putBoolean("notificationSounds", it) }
    /** Message sounds also play while the app is open on screen */
    var notificationSoundsWhenFocused by pref(
        defaults.getBoolean("notificationSoundsWhenFocused", false),
        boolCodec("notificationSoundsWhenFocused"),
    ) { putBoolean("notificationSoundsWhenFocused", it) }
    /** People who manage a space may move this person between its voice channels while in a call */
    var allowVoiceMoves by pref(defaults.getBoolean("allowVoiceMoves", true), boolCodec("allowVoiceMoves")) { putBoolean("allowVoiceMoves", it) }
    /** Other people's emoji reactions and raised hands show on their call tiles (the web's `callShowReactions`) */
    var showCallReactions by pref(defaults.getBoolean("showCallReactions", true)) { putBoolean("showCallReactions", it) }
    /** The GIF provider the picker opens on, synced like the web's `gifProvider` */
    var gifProvider by pref(
        defaults.getString("gifProvider", null)?.takeIf { it in GIF_PROVIDERS } ?: chat.mudrix.android.media.GifItem.GIPHY,
        stringCodec("gifProvider", GIF_PROVIDERS),
    ) { putString("gifProvider", it) }
    /** The sound pack for every sound without an override of its own */
    var notificationSoundPack by pref(
        defaults.getString("notificationSoundPack", null)?.takeIf(SoundPacks::isPackId) ?: SoundPacks.DEFAULT,
        packCodec("notificationSoundPack"),
    ) { putString("notificationSoundPack", it) }
    /** The mention pack of earlier versions; read as the mention override */
    var notificationMentionSoundPack by pref(
        defaults.getString("notificationMentionSoundPack", null)?.takeIf(SoundPacks::isPackId) ?: "",
        packCodec("notificationMentionSoundPack"),
    ) { putString("notificationMentionSoundPack", it) }
    /** 0-100, for message, mention and call sounds */
    var notificationSoundVolume by pref(
        defaults.getInt("notificationSoundVolume", 70).coerceIn(0, 100),
        Codec<Int>(
            "notificationSoundVolume",
            { JsonPrimitive(it) },
            { json -> (json as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it in 0.0..100.0 }?.toInt() },
        ),
    ) { putInt("notificationSoundVolume", it) }
    /** Per sound: a pack id or "off"; a sound left out follows [notificationSoundPack] */
    var soundOverrides by pref(
        defaults.getString("soundOverrides", null)
            ?.let { raw -> runCatching { SoundPacks.sanitizeOverrides(Json.parseToJsonElement(raw)) }.getOrNull() }.orEmpty(),
        Codec<Map<SoundKind, String>>(
            "soundOverrides",
            { SoundPacks.overridesJson(it) },
            { json -> SoundPacks.sanitizeOverrides(json) },
        ),
    ) { putString("soundOverrides", SoundPacks.overridesJson(it).toString()) }
    /** Microphone processing applied when a call is joined */
    var noiseSuppression by pref(defaults.getBoolean("noiseSuppression", true), boolCodec("noiseSuppression")) { putBoolean("noiseSuppression", it) }
    private var noiseFilterKind by pref(
        defaults.getString("noiseFilter", null)?.takeIf { it in NoiseFilterMode.KEYS } ?: NoiseFilterMode.STANDARD.key,
        stringCodec("noiseFilter", NoiseFilterMode.KEYS),
    ) { putString("noiseFilter", it) }
    /** Off whenever [noiseSuppression] is, which older versions still read and write */
    var noiseFilter: NoiseFilterMode
        get() = when {
            !noiseSuppression -> NoiseFilterMode.OFF
            noiseFilterKind == NoiseFilterMode.ENHANCED.key -> NoiseFilterMode.ENHANCED
            else -> NoiseFilterMode.STANDARD
        }
        set(value) {
            noiseFilterKind = value.key
            noiseSuppression = value != NoiseFilterMode.OFF
        }
    var echoCancellation by pref(defaults.getBoolean("echoCancellation", true), boolCodec("echoCancellation")) { putBoolean("echoCancellation", it) }
    var autoGainControl by pref(defaults.getBoolean("autoGainControl", true), boolCodec("autoGainControl")) { putBoolean("autoGainControl", it) }

    // Soundboard listening choices are per device (a phone in a pocket and a desktop with speakers differ), so they are not synced
    var soundboardEnabled by pref(defaults.getBoolean("soundboardEnabled", true)) { putBoolean("soundboardEnabled", it) }
    /** 0-100, separate from voice and notification volume */
    var soundboardVolume by pref(defaults.getInt("soundboardVolume", 70).coerceIn(0, 100)) { putInt("soundboardVolume", it) }
    /** People whose soundboard clips are muted on this device */
    var soundboardMutedUsers by pref(defaults.getStringSet("soundboardMutedUsers", emptySet()).orEmpty().toSet()) {
        putStringSet("soundboardMutedUsers", it)
    }

    /** Ask a person's homeserver what it runs and show it on their profile */
    /** Keeps the app connected in the background (the foreground service); on from the start in a build that has no push service */
    var keepAlive by pref(
        defaults.getBoolean("keepAlive", chat.mudrix.android.push.PushMode.current == chat.mudrix.android.push.PushMode.keepalive),
    ) { putBoolean("keepAlive", it) }
    /** The accent colour comes from the wallpaper (Material You, Android 12+) instead of the theme */
    var useSystemAccent by pref(defaults.getBoolean("useSystemAccent", false), boolCodec("useSystemAccent")) { putBoolean("useSystemAccent", it) }
    var presenceChoice by pref(enumPref("presenceChoice", PresenceChoice.auto)) { putString("presenceChoice", it.name) }
    var hideMembershipEvents by pref(defaults.getBoolean("hideMembershipEvents", false), boolCodec("hideMembershipEvents")) {
        putBoolean("hideMembershipEvents", it)
    }
    var hideProfileEvents by pref(defaults.getBoolean("hideProfileEvents", true), boolCodec("hideProfileEvents")) {
        putBoolean("hideProfileEvents", it)
    }
    var showHomeserverSoftware by pref(defaults.getBoolean("showHomeserverSoftware", true), boolCodec("showHomeserverSoftware")) {
        putBoolean("showHomeserverSoftware", it)
    }
    /** Draw the decorations, nameplates, frames and effects that come from packs, for everyone (the web's `showCosmeticPacks`) */
    var showCosmeticPacks by pref(defaults.getBoolean("showCosmeticPacks", true), boolCodec("showCosmeticPacks")) {
        putBoolean("showCosmeticPacks", it)
    }
    var notificationBanners by pref(defaults.getBoolean("notificationBanners", true)) { putBoolean("notificationBanners", it) }
    var language by pref(
        defaults.getString("language", "") ?: "",
        Codec(
            "language",
            { JsonPrimitive(it.ifEmpty { "system" }) },
            { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { if (it == "system") "" else it.takeIf { code -> code in languages } } },
            topLevel = true,
        ),
    ) {
        putString("language", it)
        applyLanguage(it)
    }
    /** Right-to-left languages mirror the layout unless this is off */
    var mirrorRtl by pref(defaults.getBoolean("mirrorRtl", true)) { putBoolean("mirrorRtl", it) }
    var developerMode by pref(defaults.getBoolean("developerMode", false)) { putBoolean("developerMode", it) }
    var pushToTalk by pref(defaults.getBoolean("pushToTalk", false)) { putBoolean("pushToTalk", it) }
    /** The removed global skip of older versions, read only to migrate it for the matching device/account */
    val legacyVerifySkippedDevice: String? get() = defaults.getString("verifySkippedDevice", null)

    fun clearLegacyVerifySkippedDevice() {
        defaults.edit().remove("verifySkippedDevice").apply()
    }

    // The chat background is kept per account on this device (it doesn't sync): the account it was loaded for
    private var chatBackgroundAccount: String? = null
    var chatBackground by pref(ChatBackgroundStyle.default) { style ->
        chatBackgroundAccount?.let { putString(chatBackgroundKey("style", it), style.name) }
    }
    var chatBackgroundDim by pref(DEFAULT_CHAT_BACKGROUND_DIM) { dim ->
        chatBackgroundAccount?.let { putFloat(chatBackgroundKey("dim", it), dim) }
    }
    var chatBackgroundPattern by pref(DEFAULT_CHAT_BACKGROUND_PATTERN) { alpha ->
        chatBackgroundAccount?.let { putFloat(chatBackgroundKey("pattern", it), alpha) }
    }
    var chatBackgroundImage by mutableStateOf<ImageBitmap?>(null)
        private set

    /** Reads the signed-in account's chat background; null (signed out) goes back to the default */
    fun loadChatBackground(userId: String?) {
        if (userId == chatBackgroundAccount) return
        chatBackgroundAccount = null
        chatBackground = userId?.let { id ->
            ChatBackgroundStyle.entries.firstOrNull { it.name == defaults.getString(chatBackgroundKey("style", id), null) }
        } ?: ChatBackgroundStyle.default
        chatBackgroundDim = userId?.let { defaults.getFloat(chatBackgroundKey("dim", it), DEFAULT_CHAT_BACKGROUND_DIM) } ?: DEFAULT_CHAT_BACKGROUND_DIM
        chatBackgroundPattern = userId?.let { defaults.getFloat(chatBackgroundKey("pattern", it), DEFAULT_CHAT_BACKGROUND_PATTERN) }
            ?: DEFAULT_CHAT_BACKGROUND_PATTERN
        chatBackgroundImage = userId?.let(::chatBackgroundFile)?.takeIf { it.exists() }
            ?.let { runCatching { BitmapFactory.decodeFile(it.path)?.asImageBitmap() }.getOrNull() }
        chatBackgroundAccount = userId
    }

    /** Removes a signed-out account's chat background and its photo */
    fun forgetChatBackground(userId: String) {
        defaults.edit()
            .remove(chatBackgroundKey("style", userId))
            .remove(chatBackgroundKey("dim", userId))
            .remove(chatBackgroundKey("pattern", userId))
            .apply()
        chatBackgroundFile(userId).delete()
        if (userId == chatBackgroundAccount) {
            chatBackgroundAccount = null
            chatBackgroundImage = null
            chatBackground = ChatBackgroundStyle.default
        }
    }

    fun lastChat(userId: String?): String? = userId?.let { defaults.getString(lastChatKey(it), null) }

    fun saveLastChat(userId: String?, roomId: String) {
        if (userId != null) defaults.edit().putString(lastChatKey(userId), roomId).apply()
    }

    fun forgetLastChat(userId: String) = defaults.edit().remove(lastChatKey(userId)).apply()

    fun recentSearches(userId: String?): List<String> =
        userId?.let { defaults.getString(recentSearchesKey(it), null) }
            ?.let { runCatching { Json.decodeFromString<List<String>>(it) }.getOrNull() }
            .orEmpty()

    fun addRecentSearch(userId: String?, query: String) {
        if (userId == null) return
        val terms = withRecentSearch(recentSearches(userId), query)
        defaults.edit().putString(recentSearchesKey(userId), Json.encodeToString(terms)).apply()
    }

    fun forgetRecentSearches(userId: String) = defaults.edit().remove(recentSearchesKey(userId)).apply()

    /** Saves the cropped photo for the current account and shows it; call off the main thread */
    fun setChatBackgroundPhoto(image: Bitmap) {
        val file = chatBackgroundFile(chatBackgroundAccount ?: throw IllegalStateException("No account"))
        val temp = File(filesDir, "${file.name}.tmp")
        temp.outputStream().use { image.compress(Bitmap.CompressFormat.JPEG, 85, it) }
        if (!temp.renameTo(file)) {
            temp.delete()
            throw java.io.IOException("Couldn't move ${temp.name}")
        }
        chatBackgroundImage = image.asImageBitmap()
    }

    fun removeChatBackgroundPhoto() {
        chatBackgroundAccount?.let { chatBackgroundFile(it).delete() }
        chatBackgroundImage = null
        chatBackground = ChatBackgroundStyle.default
    }

    private fun recentSearchesKey(userId: String) = "io.github.kapsikkum.mudrix.recentSearches.$userId"

    private fun lastChatKey(userId: String) = "io.github.kapsikkum.mudrix.lastChat.$userId"

    private fun chatBackgroundKey(name: String, userId: String) = "io.github.kapsikkum.mudrix.chatBackground.$name.$userId"

    private fun chatBackgroundFile(userId: String) =
        File(filesDir, "mudrix-chat-background-${userId.map { if (it.isLetterOrDigit()) it else '_' }.joinToString("")}.jpg")

    /** The sound overrides with the older mention pack read as the mention override */
    fun effectiveSoundOverrides(): Map<SoundKind, String> =
        if (SoundKind.Mention !in soundOverrides && notificationMentionSoundPack.isNotEmpty()) {
            soundOverrides + (SoundKind.Mention to notificationMentionSoundPack)
        } else {
            soundOverrides
        }

    /** One service's link-embed setting; YouTube keeps its own [youtubeEmbeds] and this reads it as the same three choices */
    fun linkEmbedMode(service: LinkEmbedService): LinkEmbedMode = when (service) {
        LinkEmbedService.youtube -> LinkEmbedMode.valueOf(youtubeEmbeds.name)
        LinkEmbedService.spotify -> spotifyCards
        LinkEmbedService.x -> xEmbeds
        LinkEmbedService.instagram -> instagramEmbeds
        LinkEmbedService.tiktok -> tiktokEmbeds
        LinkEmbedService.reddit -> redditEmbeds
        LinkEmbedService.facebook -> facebookEmbeds
        LinkEmbedService.threads -> threadsEmbeds
        LinkEmbedService.bluesky -> blueskyEmbeds
        LinkEmbedService.mastodon -> mastodonEmbeds
        LinkEmbedService.pinterest -> pinterestEmbeds
        LinkEmbedService.linkedin -> linkedinEmbeds
        LinkEmbedService.tumblr -> tumblrEmbeds
        LinkEmbedService.makerworld -> makerworldEmbeds
    }

    fun setLinkEmbedMode(service: LinkEmbedService, mode: LinkEmbedMode) {
        when (service) {
            LinkEmbedService.youtube -> youtubeEmbeds = YouTubeEmbeds.valueOf(mode.name)
            LinkEmbedService.spotify -> spotifyCards = mode
            LinkEmbedService.x -> xEmbeds = mode
            LinkEmbedService.instagram -> instagramEmbeds = mode
            LinkEmbedService.tiktok -> tiktokEmbeds = mode
            LinkEmbedService.reddit -> redditEmbeds = mode
            LinkEmbedService.facebook -> facebookEmbeds = mode
            LinkEmbedService.threads -> threadsEmbeds = mode
            LinkEmbedService.bluesky -> blueskyEmbeds = mode
            LinkEmbedService.mastodon -> mastodonEmbeds = mode
            LinkEmbedService.pinterest -> pinterestEmbeds = mode
            LinkEmbedService.linkedin -> linkedinEmbeds = mode
            LinkEmbedService.tumblr -> tumblrEmbeds = mode
            LinkEmbedService.makerworld -> makerworldEmbeds = mode
        }
    }
    /** The video options in the form [VideoPlan] plans with */
    fun videoUploadPrefs(): VideoPlan.UploadPrefs = VideoPlan.UploadPrefs(
        mode = VideoPlan.Mode.valueOf(videoUploadMode.name),
        height = videoUploadHeight.pixels,
        // Without a size the server limit is the target; smartMaxBytes caps it anyway
        targetBytes = videoUploadTarget.megabytes?.let { it * 1024L * 1024 } ?: Long.MAX_VALUE,
        minBytes = videoUploadMinSize.megabytes * 1024L * 1024,
    )

    /** The theme in use: the chosen one, or the one for the system's light or dark mode when following it */
    fun effectiveThemeName(systemDark: Boolean): String = when {
        !followSystemTheme -> theme
        systemDark -> systemDarkTheme
        else -> systemLightTheme
    }

    /** Whether streamer mode hides private details now: always when chosen, or "auto" while this device shares its screen */
    fun streamerModeActive(screenSharing: Boolean): Boolean =
        streamerMode == StreamerMode.on || (streamerMode == StreamerMode.auto && screenSharing)

    val chatScale: Float get() = chatFontSize / DEFAULT_CHAT_FONT_SIZE

    val chatSpacing: Float
        get() = when (chatDensity) {
            Density.compact -> 0.35f
            Density.default -> 1f
            Density.spacious -> 1.8f
        }

    val roomAvatarSize: Dp get() = RoomRowMetrics.avatarSize(uiDensity)
    val roomRowPadding: Dp get() = RoomRowMetrics.rowPadding(uiDensity)
    val roomRowMinHeight: Dp get() = RoomRowMetrics.minHeight(uiDensity)

    fun reducesMotion(systemSetting: Boolean) = when (reducedMotion) {
        ReducedMotion.system -> systemSetting
        ReducedMotion.on -> true
        ReducedMotion.off -> false
    }

    /** The settings event as this device would save it */
    fun settingsSnapshot(): JsonObject = buildJsonObject {
        for ((key, synced) in syncedTopLevel) synced.read()?.let { put(key, it) }
        put(
            "preferences",
            buildJsonObject { for ((key, synced) in syncedPreferences) synced.read()?.let { put(key, it) } },
        )
    }

    /**
     * Keeps what this version understands of a settings event, in the form [settingsSnapshot]
     * has: known keys only, with a value of the right type and an allowed value.
     */
    fun sanitizeSettings(raw: JsonObject): JsonObject = buildJsonObject {
        for ((key, synced) in syncedTopLevel) raw[key]?.let(synced.normalise)?.let { put(key, it) }
        // The upstream base keeps the preferences next to the theme instead of in a `preferences` object
        val flat = LinkedHashMap<String, JsonElement>(raw)
        LEGACY_KEYS.forEach { (old, current) -> if (current !in flat) raw[old]?.let { flat[current] = it } }
        (raw["preferences"] as? JsonObject)?.let { flat.putAll(it) }
        put(
            "preferences",
            buildJsonObject { for ((key, synced) in syncedPreferences) flat[key]?.let(synced.normalise)?.let { put(key, it) } },
        )
    }

    /** Applies a sanitized settings event ([sanitizeSettings]) to this device */
    fun applySettings(settings: JsonObject) {
        for ((key, synced) in syncedTopLevel) settings[key]?.let { synced.apply(it) }
        val prefs = settings["preferences"] as? JsonObject ?: return
        for ((key, synced) in syncedPreferences) prefs[key]?.let { synced.apply(it) }
    }

    private fun boolCodec(key: String) = Codec<Boolean>(
        key,
        { JsonPrimitive(it) },
        { json -> (json as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull },
    )

    private fun packCodec(key: String) = Codec<String>(
        key,
        { JsonPrimitive(it) },
        { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(SoundPacks::isPackId) },
    )

    private inline fun <reified E : Enum<E>> enumCodec(key: String) = Codec<E>(
        key,
        { JsonPrimitive(it.name) },
        { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { raw -> enumValues<E>().firstOrNull { it.name == raw } } },
    )

    /** Like [enumCodec], also reading the upstream base's name for the logo (`hat`) */
    private fun avatarPlaceholderCodec() = Codec<AvatarPlaceholderStyle>(
        "avatarPlaceholder",
        { JsonPrimitive(it.name) },
        { json ->
            when ((json as? JsonPrimitive)?.takeIf { it.isString }?.content) {
                "logo", "hat" -> AvatarPlaceholderStyle.logo
                "letter" -> AvatarPlaceholderStyle.letter
                else -> null
            }
        },
    )

    /** A built-in theme's name, or a custom theme's (`custom:<id>`, which may not have arrived yet) */
    private fun themeCodec(key: String, topLevel: Boolean = false) = Codec<String>(
        key,
        { JsonPrimitive(it) },
        { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(Themes::isValidName) },
        topLevel,
    )

    private fun <E> jsonEnumCodec(key: String, entries: List<E>) where E : Enum<E>, E : JsonName = Codec<E>(
        key,
        { JsonPrimitive(it.json) },
        { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { raw -> entries.firstOrNull { it.json == raw } } },
    )

    private fun <E> jsonEnumPref(key: String, entries: List<E>, fallback: E): E where E : Enum<E>, E : JsonName =
        defaults.getString(key, null)?.let { raw -> entries.firstOrNull { it.json == raw } } ?: fallback

    private fun numberCodec(key: String, range: ClosedFloatingPointRange<Float>) = Codec<Float>(
        key,
        { if (it % 1f == 0f) JsonPrimitive(it.toInt()) else JsonPrimitive(it) },
        { json -> (json as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.toFloat()?.takeIf { it in range } },
    )

    private fun stringCodec(key: String, allowed: Set<String>, topLevel: Boolean = false) = Codec<String>(
        key,
        { JsonPrimitive(it) },
        { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it in allowed } },
        topLevel,
    )

    /** A setting that is absent until chosen: nothing is written for null */
    private fun nullableStringCodec(key: String, allowed: Set<String>) = Codec<String?>(
        key,
        { it?.let(::JsonPrimitive) },
        { json -> (json as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it in allowed } },
        topLevel = true,
    )

    private inline fun <reified E : Enum<E>> enumPref(key: String, fallback: E): E =
        defaults.getString(key, null)?.let { raw -> enumValues<E>().firstOrNull { it.name == raw } } ?: fallback

    /** A Compose-observable setting saved on every change; with a [codec] it also syncs through account data */
    private fun <T> pref(initial: T, codec: Codec<T>? = null, write: android.content.SharedPreferences.Editor.(T) -> Unit) =
        object : kotlin.properties.ReadWriteProperty<Any?, T> {
            private val state = mutableStateOf(initial)

            init {
                if (codec != null) {
                    val synced = Synced(
                        read = { codec.toJson(state.value) },
                        normalise = { json -> codec.fromJson(json)?.let(codec.toJson) },
                        apply = { json ->
                            val value = codec.fromJson(json)
                            if (value != null && value != state.value) assign(value)
                            value != null
                        },
                    )
                    (if (codec.topLevel) syncedTopLevel else syncedPreferences)[codec.key] = synced
                }
            }

            private fun assign(value: T) {
                state.value = value
                defaults.edit().apply { write(value) }.apply()
            }

            override fun getValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>) = state.value
            override fun setValue(thisRef: Any?, property: kotlin.reflect.KProperty<*>, value: T) {
                assign(value)
                if (codec != null) onSyncedSettingsChange?.invoke()
            }
        }

    /** Android switches the app's language right away (per-app languages) */
    private fun applyLanguage(language: String) {
        AppCompatDelegate.setApplicationLocales(
            if (language.isEmpty()) LocaleListCompat.getEmptyLocaleList() else LocaleListCompat.forLanguageTags(language),
        )
    }

    companion object {
        val CHAT_FONT_SIZES = listOf(12f, 14f, 15f, 16f, 18f, 20f, 24f)
        const val DEFAULT_CHAT_FONT_SIZE = 15f
        const val DEFAULT_CHAT_BACKGROUND_DIM = 0.4f
        const val DEFAULT_CHAT_BACKGROUND_PATTERN = 0.12f

        private val LAYOUTS = setOf("classic", "modern", "compact")
        private val NAVIGATION_STYLES = setOf("rail", "classic")
        /** The GIF providers a build can offer (`media/GifItem.kt`) */
        val GIF_PROVIDERS = setOf(chat.mudrix.android.media.GifItem.GIPHY, chat.mudrix.android.media.GifItem.KLIPY)

        /** Names this app used before it followed the web's settings, by the key they are now under */
        private val LEGACY_KEYS = mapOf("sendTyping" to "typingIndicators", "notificationSound" to "notificationSounds")
    }
}
