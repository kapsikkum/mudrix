package chat.mudrix.android.ui.settings

import android.text.format.DateFormat
import android.view.View
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.pm.PackageInfoCompat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.TimelineModel
import chat.mudrix.android.matrix.accountDataJSON
import chat.mudrix.android.matrix.profile
import chat.mudrix.core.UserProfile
import kotlinx.serialization.json.JsonObject
import chat.mudrix.android.matrix.AppPreferences
import chat.mudrix.android.matrix.AvatarPlaceholderStyle
import chat.mudrix.android.matrix.DateFormatStyle
import chat.mudrix.android.matrix.Density
import chat.mudrix.android.matrix.EmojiOnlySize
import chat.mudrix.android.matrix.InviteBlocking
import chat.mudrix.android.matrix.LinkPreviews
import chat.mudrix.android.matrix.PresenceChoice
import chat.mudrix.android.matrix.MessageLayout
import chat.mudrix.android.matrix.MessageMention
import chat.mudrix.android.matrix.NavigationStyle
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.matrix.ReducedMotion
import chat.mudrix.android.matrix.StreamerMode
import chat.mudrix.android.matrix.TimeFormat
import chat.mudrix.android.matrix.deviceId
import chat.mudrix.android.matrix.writeStatusMode
import chat.mudrix.android.ui.Avatar
import chat.mudrix.android.ui.ConfirmDialog
import chat.mudrix.android.ui.Spinner
import chat.mudrix.android.ui.CopyToast
import chat.mudrix.android.ui.GroupedRow
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.WizardLogo
import chat.mudrix.android.ui.theme.CustomTheme
import chat.mudrix.android.ui.theme.Themes
import chat.mudrix.android.ui.room.MentionColors
import chat.mudrix.android.ui.room.MessageText
import chat.mudrix.android.ui.theme.MudrixTheme
import chat.mudrix.android.ui.theme.nameColor
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

@Composable
internal fun AppearanceSettings(onBack: () -> Unit) {
    val prefs = LocalPrefs.current
    val customs = prefs.customThemes
    val themeHasIcon = Themes.hasThemedLogo(prefs.effectiveThemeName(isSystemInDarkTheme()))
    val themeNames = Themes.builtin.map { it.label } + customs.map { it.themeName }
    val themeOptions = themeNames.map { name -> name to Themes.label(name, customs) }

    SettingsPage(tr("settings.appearance.title"), onBack) {
        SettingsSection {
            Box {
                ChatBackground(Modifier.matchParentSize())
                ChatPreview()
            }
        }

        ChatBackgroundSection()

        SettingsSection {
            ToggleRow(
                tr("settings.appearance.followSystemTheme"),
                prefs.followSystemTheme,
                { prefs.followSystemTheme = it },
                note = tr("settings.appearance.followSystemThemeNote"),
            )
            SettingsDivider()
            if (prefs.followSystemTheme) {
                PickerRow(tr("settings.appearance.systemDarkTheme"), prefs.systemDarkTheme, themeOptions, { prefs.systemDarkTheme = it })
                SettingsDivider()
                PickerRow(tr("settings.appearance.systemLightTheme"), prefs.systemLightTheme, themeOptions, { prefs.systemLightTheme = it })
            } else {
                // So many themes don't fit beside the label, so it sits above them
                SettingsItem {
                    Text(tr("settings.appearance.theme"), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                    Row(
                        Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4),
                    ) {
                        themeNames.forEach { name ->
                            val selected = prefs.theme == name
                            val label = Themes.label(name, customs)
                            Box(
                                Modifier
                                    .padding(WZ.Space.space1)
                                    .size(WZ.Space.space9)
                                    .clip(CircleShape)
                                    .background(swatch(name, customs))
                                    .border(if (selected) 2.5.dp else 1.dp, if (selected) theme.accent else theme.border, CircleShape)
                                    .clickable { prefs.theme = name }
                                    .semantics {
                                        contentDescription = label
                                        this.selected = selected
                                        role = Role.RadioButton
                                    },
                            )
                        }
                    }
                }
            }
            SettingsDivider()
            PickerRow(
                tr("settings.appearance.messageLayout"),
                prefs.messageLayout,
                listOf(
                    MessageLayout.modern to tr("settings.appearance.modern"),
                    MessageLayout.classic to tr("settings.appearance.classic"),
                    MessageLayout.compact to tr("settings.appearance.compact"),
                ),
                { prefs.messageLayout = it },
            )
            SettingsDivider()
            if (prefs.messageLayout == MessageLayout.classic) {
                ToggleRow(tr("settings.appearance.alignOwnRight"), prefs.alignOwnRight, { prefs.alignOwnRight = it })
                SettingsDivider()
            }
            SettingsItem(verticalArrangement = Arrangement.spacedBy(WZ.Space.space2)) {
                Text(tr("settings.appearance.navigation.title"), style = wizardFont(WZ.FontSize.lg), color = theme.textPrimary)
                NavigationOption(
                    tr("settings.appearance.navigation.modern"),
                    tr("settings.appearance.navigation.modernNote"),
                    prefs.navigationStyle == NavigationStyle.rail,
                ) { prefs.navigationStyle = NavigationStyle.rail }
                NavigationOption(
                    tr("settings.appearance.navigation.classic"),
                    tr("settings.appearance.navigation.classicNote"),
                    prefs.navigationStyle == NavigationStyle.classic,
                ) { prefs.navigationStyle = NavigationStyle.classic }
            }
            SettingsDivider()
            SettingsItem {
                Row(
                    Modifier.pointerInput(Unit) {
                        detectTapGestures(onDoubleTap = { prefs.chatFontSize = AppPreferences.DEFAULT_CHAT_FONT_SIZE })
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(tr("settings.appearance.textSize"), Modifier.weight(1f), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                    Text(
                        tr("settings.appearance.textSizePx", "${prefs.chatFontSize.toInt()}"),
                        style = wizardFont(WZ.FontSize.sm, FontWeight.Medium),
                        color = theme.textMuted,
                    )
                }
                val sizes = AppPreferences.CHAT_FONT_SIZES
                Slider(
                    value = sizes.indexOf(prefs.chatFontSize).takeIf { it >= 0 }?.toFloat() ?: 2f,
                    onValueChange = { prefs.chatFontSize = sizes[Math.round(it).coerceIn(0, sizes.lastIndex)] },
                    valueRange = 0f..sizes.lastIndex.toFloat(),
                    steps = sizes.size - 2,
                    colors = SliderDefaults.colors(
                        thumbColor = theme.accent,
                        activeTrackColor = theme.accent,
                        inactiveTrackColor = theme.fill,
                        activeTickColor = theme.textOnAccent.copy(alpha = 0.5f),
                        inactiveTickColor = theme.textMuted.copy(alpha = 0.5f),
                    ),
                )
            }
            SettingsDivider()
            PickerRow(tr("settings.appearance.density"), prefs.chatDensity, densityOptions(), { prefs.chatDensity = it })
            SettingsDivider()
            ToggleRow(tr("settings.appearance.colorUsernames"), prefs.colorUsernames, { prefs.colorUsernames = it })
            SettingsDivider()
            ToggleRow(
                tr("settings.appearance.prettifyLinks"),
                prefs.prettifyLinks,
                { prefs.prettifyLinks = it },
                note = tr("settings.appearance.prettifyLinksNote"),
            )
            SettingsDivider()
            ToggleRow(
                tr("settings.appearance.groupImages"),
                prefs.groupImages,
                { prefs.groupImages = it },
                note = tr("settings.appearance.groupImagesNote"),
            )
            if (android.os.Build.VERSION.SDK_INT >= 31) {
                SettingsDivider()
                ToggleRow(
                    tr("settings.appearance.systemAccent"),
                    prefs.useSystemAccent,
                    { prefs.useSystemAccent = it },
                    note = tr("mobile.systemAccentNote"),
                )
            }
            SettingsDivider()
            ToggleRow(
                tr("settings.appearance.hideMembershipEvents"),
                prefs.hideMembershipEvents,
                { prefs.hideMembershipEvents = it },
                note = tr("settings.appearance.hideMembershipEventsNote"),
            )
            SettingsDivider()
            ToggleRow(
                tr("settings.appearance.hideProfileEvents"),
                prefs.hideProfileEvents,
                { prefs.hideProfileEvents = it },
                note = tr("settings.appearance.hideProfileEventsNote"),
            )
            SettingsDivider()
            // Android can't swap the launcher icon per theme, so this themes the in-app logo
            ToggleRow(
                tr("settings.appearance.themedAppIcon"),
                themeHasIcon && prefs.themedAppIcon,
                { prefs.themedAppIcon = it },
                disabled = !themeHasIcon,
            )
        }

        CustomThemesSection()

        SettingsSection {
            PickerRow(
                tr("settings.appearance.uiDensity"),
                prefs.uiDensity,
                densityOptions(),
                { prefs.uiDensity = it },
                note = tr("settings.appearance.uiDensityNote"),
            )
            SettingsDivider()
            ToggleRow(tr("settings.appearance.showRoomAvatars"), prefs.showRoomAvatars, { prefs.showRoomAvatars = it })
            SettingsDivider()
            PickerRow(
                tr("settings.appearance.avatarPlaceholder"),
                prefs.avatarPlaceholder,
                listOf(
                    AvatarPlaceholderStyle.logo to tr("settings.appearance.avatarPlaceholderLogo"),
                    AvatarPlaceholderStyle.letter to tr("settings.appearance.avatarPlaceholderLetter"),
                ),
                { prefs.avatarPlaceholder = it },
            )
            SettingsDivider()
            ToggleRow(tr("settings.appearance.showSpaceAvatars"), prefs.showSpaceAvatars, { prefs.showSpaceAvatars = it })
            SettingsDivider()
            ToggleRow(tr("settings.appearance.openLastChat"), prefs.openLastChat, { prefs.openLastChat = it })
            // The Modern rail's Home pane always lists the direct messages; Classic has a DMs tab unless this is on
            if (prefs.navigationStyle == NavigationStyle.classic) {
                SettingsDivider()
                ToggleRow(tr("settings.appearance.mergeHomeAndDms"), prefs.mergeHomeAndDms, { prefs.mergeHomeAndDms = it })
            }
        }

        SettingsSection {
            PickerRow(
                tr("settings.appearance.timeFormat"),
                prefs.timeFormat,
                listOf(
                    TimeFormat.auto to tr("settings.appearance.timeFormatAuto"),
                    TimeFormat.h12 to tr("settings.appearance.timeFormat12h"),
                    TimeFormat.h24 to tr("settings.appearance.timeFormat24h"),
                ),
                { prefs.timeFormat = it },
            )
            SettingsDivider()
            PickerRow(
                tr("settings.appearance.dateFormat"),
                prefs.dateFormat,
                listOf(
                    DateFormatStyle.long to tr("settings.appearance.dateFormatLong"),
                    DateFormatStyle.dmy to tr("settings.appearance.dateFormatDmy"),
                    DateFormatStyle.mdy to tr("settings.appearance.dateFormatMdy"),
                    DateFormatStyle.ymd to tr("settings.appearance.dateFormatYmd"),
                ),
                { prefs.dateFormat = it },
            )
        }

        SettingsSection(tr("settings.appearance.emoji")) {
            PickerRow(
                tr("settings.appearance.emojiOnlySize"),
                prefs.emojiOnlySize,
                listOf(
                    EmojiOnlySize.normal to tr("settings.appearance.emojiOnlySizeNormal"),
                    EmojiOnlySize.large to tr("settings.appearance.emojiOnlySizeLarge"),
                    EmojiOnlySize.jumbo to tr("settings.appearance.emojiOnlySizeJumbo"),
                ),
                { prefs.emojiOnlySize = it },
                note = tr("settings.appearance.emojiOnlySizeNote"),
            )
            SettingsDivider()
            ToggleRow(
                tr("settings.appearance.emoticonsToEmoji"),
                prefs.emoticonsToEmoji,
                { prefs.emoticonsToEmoji = it },
                note = tr("settings.appearance.emoticonsToEmojiNote"),
            )
        }
    }
}

@Composable
private fun densityOptions() = listOf(
    Density.compact to tr("settings.appearance.densityCompact"),
    Density.default to tr("settings.appearance.densityDefault"),
    Density.spacious to tr("settings.appearance.densitySpacious"),
)

private fun swatch(name: String, customs: List<CustomTheme>): Brush {
    val resolved = Themes.resolve(name, customs)
    return Brush.linearGradient(0f to resolved.bgSecondary, 0.5f to resolved.bgSecondary, 0.5f to resolved.accent, 1f to resolved.accent)
}

/** Two sample messages in the current theme, text size, density and layout */
@Composable
internal fun ChatPreview() {
    val session = LocalSession.current
    val now = remember { System.currentTimeMillis() }
    val ownName = session.displayName ?: session.userId ?: tr("nav.you")
    Column(Modifier.fillMaxWidth().padding(vertical = WZ.Space.space4)) {
        PreviewMessage(
            "Muddy",
            null,
            "settings.appearance.previewOtherMessage",
            mention = mentionLabel(ownName),
            mentionsMe = true,
            isOwn = false,
            senderId = "@muddy:example.org",
            timestamp = now - 120_000,
        )
        PreviewMessage(
            ownName,
            session.avatarUrl,
            "settings.appearance.previewOwnMessage",
            mention = mentionLabel("Muddy"),
            mentionsMe = false,
            senderId = session.userId ?: "@you:example.org",
            isOwn = true,
            timestamp = now - 60_000,
        )
    }
}

private fun mentionLabel(name: String) = if (name.startsWith("@")) name else "@$name"

@Composable
private fun PreviewMessage(
    sender: String,
    avatarUrl: String?,
    textKey: String,
    mention: String,
    mentionsMe: Boolean,
    isOwn: Boolean,
    senderId: String,
    timestamp: Long,
) {
    val body = tr(textKey, mention)
    val prefs = LocalPrefs.current
    val context = LocalContext.current
    val scale = prefs.chatScale
    val spacing = prefs.chatSpacing
    val isClassic = prefs.messageLayout == MessageLayout.classic
    val alignRight = isClassic && isOwn && prefs.alignOwnRight
    val linkColor = theme.linkColor
    val text = MessageText.attributed(
        body,
        prefs.prettifyLinks,
        linkColor,
        mentions = listOf(MessageMention(mention, "", isOwn = mentionsMe)),
        mentionColors = MentionColors(theme.mention, if (isClassic && isOwn && theme.isDark) theme.textOnAccent else theme.accent),
        onMention = {},
    )
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = WZ.Space.space6)
            .padding(top = (6 * spacing).dp, bottom = (2 * spacing).dp),
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        if (alignRight) {
            Spacer(Modifier.width(WZ.SizeAvatar.md))
        } else {
            Avatar(sender, avatarUrl, size = WZ.SizeAvatar.md, modifier = Modifier.padding(top = WZ.Space.space1))
        }
        Column(
            Modifier.weight(1f).padding(end = WZ.Space.space5),
            horizontalAlignment = if (alignRight) Alignment.End else Alignment.Start,
        ) {
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space4)) {
                if (!alignRight) {
                    Text(
                        sender,
                        Modifier.weight(1f, fill = false),
                        style = wizardFont(WZ.FontSize.md * scale, FontWeight.SemiBold),
                        color = nameColor(senderId),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    DateFormat.getTimeFormat(context).format(Date(timestamp)),
                    style = wizardFont(WZ.FontSize.sm * scale),
                    color = theme.textMuted,
                )
            }
            Text(
                text,
                Modifier
                    .then(
                        if (isClassic) {
                            Modifier
                                .clip(RoundedCornerShape(WZ.Radius.xl))
                                .background(if (isOwn) theme.msgMineBg else theme.msgOtherBg)
                                .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4)
                        } else {
                            Modifier
                        },
                    ),
                style = wizardFont((if (isClassic) WZ.FontSize.md else 15.sp) * scale).copy(lineHeight = (if (isClassic) WZ.FontSize.md else 15.sp) * scale * 1.55f),
                color = if (isClassic && isOwn && theme.isDark) theme.textOnAccent else theme.textPrimary,
            )
        }
    }
}

@Composable
internal fun AccessibilitySettings(onBack: () -> Unit) {
    val prefs = LocalPrefs.current
    SettingsPage(tr("settings.accessibility.title"), onBack) {
        SettingsSection {
            PickerRow(
                tr("settings.accessibility.reducedMotion"),
                prefs.reducedMotion,
                listOf(
                    ReducedMotion.system to tr("settings.accessibility.reducedMotionSystem"),
                    ReducedMotion.on to tr("settings.accessibility.reducedMotionOn"),
                    ReducedMotion.off to tr("settings.accessibility.reducedMotionOff"),
                ),
                { prefs.reducedMotion = it },
                note = tr("settings.accessibility.reducedMotionNote"),
            )
        }
        SettingsSection(note = tr("settings.accessibility.autoplayGifsNoteTouch")) {
            ToggleRow(tr("settings.accessibility.autoplayGifs"), prefs.autoplayGifs, { prefs.autoplayGifs = it })
        }
    }
}

@Composable
internal fun PrivacySettings(onBack: () -> Unit) {
    val prefs = LocalPrefs.current
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    // Do not disturb lives in the extended-profile status field, so it is only offered where that exists
    var statusMode by remember { mutableStateOf<String?>(null) }
    var supportsStatus by remember { mutableStateOf(false) }
    LaunchedEffect(session.client) {
        val client = session.client ?: return@LaunchedEffect
        supportsStatus = runCatching { client.supportsExtendedProfiles() }.getOrDefault(false)
        val me = session.userId
        if (!supportsStatus || me == null) return@LaunchedEffect
        statusMode = runCatching { client.profileFields(me) }.getOrNull()
            ?.let(ProfileFields::parse)
            ?.let { ProfileFields.activeStatus(it.status)?.mode }
    }
    SettingsPage(tr("settings.privacy.title"), onBack) {
        SettingsSection(tr("settings.privacy.chat")) {
            ToggleRow(
                tr("settings.privacy.typingIndicators"),
                prefs.typingIndicators,
                { prefs.typingIndicators = it },
                note = tr("settings.privacy.typingIndicatorsNote"),
            )
            SettingsDivider()
            ToggleRow(tr("settings.privacy.sendReadReceipts"), prefs.sendReadReceipts, { prefs.sendReadReceipts = it }, note = tr("settings.privacy.readReceiptsNote"))
            SettingsDivider()
            PickerRow(
                tr("settings.privacy.linkPreviews"),
                prefs.linkPreviews,
                listOf(
                    LinkPreviews.off to tr("settings.privacy.linkPreviewsOff"),
                    LinkPreviews.unencrypted to tr("settings.privacy.linkPreviewsUnencrypted"),
                    LinkPreviews.all to tr("settings.privacy.linkPreviewsAll"),
                ),
                { prefs.linkPreviews = it },
                note = tr("settings.privacy.linkPreviewsNote"),
            )
        }
        SettingsSection(tr("settings.privacy.streamer.title")) {
            PickerRow(
                tr("settings.privacy.streamer.mode"),
                prefs.streamerMode,
                listOf(
                    StreamerMode.off to tr("settings.privacy.streamer.off"),
                    StreamerMode.auto to tr("settings.privacy.streamer.auto"),
                    StreamerMode.on to tr("settings.privacy.streamer.on"),
                ),
                { prefs.streamerMode = it },
                note = tr("settings.privacy.streamer.note"),
            )
        }
        SettingsSection {
            ToggleRow(
                tr("settings.desktop.blockScreenCapture"),
                prefs.blockScreenCapture,
                { prefs.blockScreenCapture = it },
                note = tr("settings.desktop.blockScreenCaptureNote"),
            )
        }
        SettingsSection(tr("settings.privacy.other")) {
            ToggleRow(
                tr("settings.appearance.showPresenceDots"),
                prefs.showPresenceDots,
                { prefs.showPresenceDots = it },
                note = tr("settings.appearance.showPresenceDotsNote"),
            )
            SettingsDivider()
            ToggleRow(tr("settings.privacy.showPresence"), prefs.showPresence, { prefs.showPresence = it }, note = tr("settings.privacy.showPresenceNote"))
            if (prefs.showPresence) {
                SettingsDivider()
                val statusDnd = statusMode == ProfileFields.STATUS_DND
                PickerRow(
                    tr("presence.changeStatus"),
                    if (statusDnd) ProfileFields.STATUS_DND else prefs.presenceChoice.name,
                    buildList {
                        add(PresenceChoice.auto.name to tr("presence.auto"))
                        add(PresenceChoice.online.name to tr("presence.online"))
                        add(PresenceChoice.away.name to tr("presence.away"))
                        add(PresenceChoice.invisible.name to tr("mobile.presence.invisible"))
                        if (supportsStatus) add(ProfileFields.STATUS_DND to tr("profile.status.modeDnd"))
                    },
                    { choice ->
                        if (choice == ProfileFields.STATUS_DND) {
                            // Like the web: Matrix presence stays online and the dot comes from the status field
                            prefs.presenceChoice = PresenceChoice.online
                            scope.launch {
                                runCatching { session.writeStatusMode(ProfileFields.STATUS_DND) }
                                    .onSuccess { statusMode = ProfileFields.STATUS_DND }
                                    .onFailure { CopyToast.show(L10n.format("common.saveFailed", it.message ?: ""), CopyToast.Kind.error) }
                            }
                        } else {
                            prefs.presenceChoice = PresenceChoice.entries.firstOrNull { it.name == choice } ?: PresenceChoice.auto
                            if (statusDnd) {
                                scope.launch {
                                    runCatching { session.writeStatusMode(null) }.onSuccess { statusMode = null }
                                }
                            }
                        }
                    },
                )
            }
            SettingsDivider()
            ToggleRow(
                tr("settings.privacy.showHomeserverSoftware"),
                prefs.showHomeserverSoftware,
                { prefs.showHomeserverSoftware = it },
                note = tr("settings.privacy.showHomeserverSoftwareNote"),
            )
            SyncSettingsRow()
            BlockInvitesRow()
        }
        IgnoredUsersSection()
    }
}

/** The people you have ignored (m.ignored_user_list), each with Unignore */
@Composable
private fun IgnoredUsersSection() {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var ignored by remember { mutableStateOf(listOf<UserProfile>()) }
    var loaded by remember { mutableStateOf(false) }
    var unignoring by remember { mutableStateOf<UserProfile?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(session.client) {
        val content = session.accountDataJSON("m.ignored_user_list")
        val ids = (content?.get("ignored_users") as? JsonObject)?.keys?.sorted().orEmpty()
        ignored = ids.map { id -> session.profile(id) ?: UserProfile(id, isIgnored = true) }
        loaded = true
    }
    SettingsSection(tr("settings.privacy.ignoredUsers"), tr("settings.privacy.ignoredUsersNote")) {
        if (!loaded) {
            SettingsItem(horizontalAlignment = Alignment.CenterHorizontally) { Spinner() }
        } else if (ignored.isEmpty()) {
            SettingsItem {
                Text(tr("settings.privacy.ignoredUsersEmpty"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
            }
        }
        ignored.forEachIndexed { index, user ->
            if (index > 0) SettingsDivider()
            val name = user.displayName?.ifEmpty { null } ?: TimelineModel.localpart(user.userId)
            Row(
                Modifier.fillMaxWidth().padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
            ) {
                Avatar(name, user.avatarUrl, WZ.SizeAvatar.sm, id = user.userId)
                Column(Modifier.weight(1f)) {
                    Text(name, style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold), color = theme.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(user.userId, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Text(
                    tr("profile.unignoreUser"),
                    Modifier.clickable { unignoring = user }.padding(WZ.Space.space2),
                    style = wizardFont(WZ.FontSize.md, FontWeight.SemiBold),
                    color = theme.control,
                )
            }
        }
    }
    error?.let { StatusText(it) }
    unignoring?.let { user ->
        ConfirmDialog(
            title = tr("profile.unignoreUserConfirmTitle", user.displayName?.ifEmpty { null } ?: TimelineModel.localpart(user.userId)),
            confirmLabel = tr("profile.unignoreUser"),
            onConfirm = {
                scope.launch {
                    try {
                        session.requireClient.unignoreUser(user.userId)
                        error = null
                        ignored = ignored.filter { it.userId != user.userId }
                    } catch (e: Exception) {
                        error = L10n.format("common.saveFailed", e.message ?: e.toString())
                    }
                }
            },
            onDismiss = { unignoring = null },
            message = tr("profile.unignoreUserConfirmBody"),
            destructive = false,
        )
    }
}

/** Whether this device follows the account's settings or keeps its own; the core stores the choice */
@Composable
private fun SyncSettingsRow() {
    val client = LocalSession.current.client ?: return
    val scope = rememberCoroutineScope()
    var enabled by remember { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(client) { enabled = runCatching { client.settingsSyncEnabled() }.getOrNull() }
    val checked = enabled ?: return
    SettingsDivider()
    ToggleRow(
        tr("settings.privacy.syncSettings"),
        checked,
        { next ->
            enabled = next
            scope.launch {
                try {
                    client.setSettingsSyncEnabled(next)
                } catch (e: Exception) {
                    enabled = !next
                    CopyToast.show(L10n.format("common.saveFailed", e.message ?: ""), CopyToast.Kind.error)
                }
            }
        },
        note = tr("settings.privacy.syncSettingsNote"),
    )
}

/** "Block all invites" (MSC4380); not shown when the homeserver has no such setting */
@Composable
private fun BlockInvitesRow() {
    val session = LocalSession.current
    val scope = rememberCoroutineScope()
    var eventType by remember { mutableStateOf<String?>(null) }
    var blocked by remember { mutableStateOf(false) }
    LaunchedEffect(session.client) {
        val client = session.client ?: return@LaunchedEffect
        val type = runCatching { InviteBlocking.eventType(client.serverFeatures().unstableFeatures) }.getOrNull() ?: return@LaunchedEffect
        blocked = InviteBlocking.isBlocked(runCatching { client.accountData(type) }.getOrNull())
        eventType = type
    }
    val type = eventType ?: return
    SettingsDivider()
    ToggleRow(
        tr("settings.privacy.blockInvites"),
        blocked,
        { next ->
            val client = session.client ?: return@ToggleRow
            val before = blocked
            blocked = next
            scope.launch {
                try {
                    client.setAccountData(type, InviteBlocking.content(next))
                } catch (e: Exception) {
                    blocked = before
                    CopyToast.show(L10n.format("settings.privacy.blockInvitesFailed", e.message ?: ""), CopyToast.Kind.error)
                }
            }
        },
        note = tr("settings.privacy.blockInvitesNote"),
    )
}

/** The app language; Android applies it right away (per-app languages), so there's no "reopen" note */
@Composable
internal fun LanguageSettings(onBack: () -> Unit) {
    val prefs = LocalPrefs.current
    SettingsPage(tr("settings.language.title"), onBack) {
        SettingsSection {
            PickerRow(
                tr("settings.language.languageDisplay"),
                prefs.language,
                listOf("" to tr("settings.language.languageSystem")) +
                    prefs.languages.map { code -> code to languageLabel(code) },
                { prefs.language = it },
            )
            // The app's language, not the layout: the layout stays left to right while this is off
            if (LocalConfiguration.current.layoutDirection == View.LAYOUT_DIRECTION_RTL) {
                SettingsDivider()
                ToggleRow(tr("settings.language.mirrorRtl"), prefs.mirrorRtl, { prefs.mirrorRtl = it })
            }
        }
    }
}

@Composable
internal fun DeveloperSettings(onBack: () -> Unit) {
    val prefs = LocalPrefs.current
    val session = LocalSession.current
    var tokenExpanded by remember { mutableStateOf(false) }
    var showAccountData by remember { mutableStateOf(false) }
    SettingsPage(tr("developer.title"), onBack) {
        SettingsSection {
            ToggleRow(
                tr("developer.enable"),
                prefs.developerMode,
                { prefs.developerMode = it },
                note = tr("developer.enableDescription"),
            )
        }
        if (prefs.developerMode) {
            SettingsSection {
                val rotation by animateFloatAsState(if (tokenExpanded) 90f else 0f, label = "disclosure")
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = WZ.Space.space11)
                        .clickable { tokenExpanded = !tokenExpanded }
                        .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(tr("developer.accessToken"), Modifier.weight(1f), style = wizardFont(WZ.FontSize.md), color = theme.textPrimary)
                    Box(Modifier.rotate(rotation)) {
                        PhIcon("caret-right", chat.mudrix.android.ui.PhWeight.bold, size = WZ.SizeIcon.xs, tint = theme.control)
                    }
                }
                AnimatedVisibility(tokenExpanded) {
                    Column {
                        Row(
                            Modifier.padding(horizontal = WZ.Space.space5),
                            horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                        ) {
                            PhIcon("warning", size = WZ.SizeIcon.sm, tint = theme.warningColor)
                            Text(tr("developer.accessTokenWarning"), style = wizardFont(WZ.FontSize.sm), color = theme.warningColor)
                        }
                        CopyRow(tr("developer.accessToken"), session.client?.session?.accessToken ?: "", secret = true)
                    }
                }
                SettingsDivider()
                CopyRow(tr("developer.homeserverUrl"), session.client?.session?.homeserverUrl ?: "")
                session.deviceId?.let { deviceId ->
                    SettingsDivider()
                    CopyRow(tr("settings.sessions.deviceId"), deviceId)
                }
            }
            SettingsSection {
                Text(
                    tr("developer.accountData.title"),
                    Modifier
                        .fillMaxWidth()
                        .clickable { showAccountData = true }
                        .heightIn(min = WZ.Space.space11)
                        .padding(horizontal = WZ.Space.space5, vertical = WZ.Space.space4),
                    style = wizardFont(WZ.FontSize.md),
                    color = theme.textPrimary,
                )
            }
            DeveloperToolsSections()
        }
    }
    if (showAccountData) AccountDataSheet(onDismiss = { showAccountData = false })
}

private const val HELP_URL = "https://kapsikkum.github.io/mudrix/help/"

@Composable
internal fun AboutSettings(onBack: () -> Unit) {
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    val whatsNew = remember { WhatsNew.latest(context) }
    var showWhatsNew by remember { mutableStateOf(false) }
    var update by remember { mutableStateOf<AppUpdateState>(AppUpdateState.Idle) }
    val versionName = remember {
        runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }.getOrNull() ?: "0.0.0"
    }
    val version = remember {
        runCatching {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            "v${info.versionName ?: "?"} (${PackageInfoCompat.getLongVersionCode(info)})"
        }.getOrDefault("v? (?)")
    }
    SettingsPage(tr("settings.about.title"), onBack) {
        SettingsSection {
            SettingsItem(horizontalAlignment = Alignment.CenterHorizontally) {
                WizardLogo(size = WZ.Space.space12)
                Text(tr("app.name"), style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold), color = theme.textPrimary)
                Text(tr("auth.tagline"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
                Text(version, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
            }
        }
        SettingsSection {
            GroupedRow(tr("titleBar.help"), icon = "question", iconTint = theme.textPrimary, onClick = { uriHandler.openUri(HELP_URL) })
            SettingsDivider()
            GroupedRow(tr("settings.downloadMudrixForDesktop"), icon = "download-simple", iconTint = theme.textPrimary, onClick = {
                uriHandler.openUri("https://github.com/kapsikkum/mudrix/releases/latest")
            })
            SettingsDivider()
            GroupedRow(tr("settings.about.viewSourceOnGitHub"), icon = "code", iconTint = theme.textPrimary, onClick = {
                uriHandler.openUri("https://github.com/kapsikkum/mudrix")
            })
            if (whatsNew != null) {
                SettingsDivider()
                GroupedRow(tr("whatsNew.title"), icon = "sparkle", iconTint = theme.textPrimary, onClick = { showWhatsNew = true })
            }
            SettingsDivider()
            GroupedRow(tr("settings.about.shareLogs"), icon = "file", iconTint = theme.textPrimary, onClick = { scope.launch { shareLogs(context) } })
            SettingsDivider()
            GroupedRow(tr("settings.about.privacyPolicy"), icon = "shield-check", iconTint = theme.textPrimary, onClick = {
                uriHandler.openUri("${HELP_URL}privacy.html")
            })
        }

        SettingsSection(tr("settings.about.updates")) {
            SettingsItem {
                val checking = update == AppUpdateState.Checking
                LabelButton(
                    tr(if (checking) "update.checking" else "update.checkNow"),
                    "arrow-counter-clockwise",
                    {
                        if (!checking) {
                            update = AppUpdateState.Checking
                            scope.launch { update = AppUpdates.check(versionName) }
                        }
                    },
                    enabled = !checking,
                )
                when (val state = update) {
                    AppUpdateState.UpToDate -> Text(
                        tr("update.upToDate"),
                        style = wizardFont(WZ.FontSize.sm),
                        color = theme.success,
                    )
                    AppUpdateState.Failed -> Text(
                        tr("update.checkFailed"),
                        style = wizardFont(WZ.FontSize.sm),
                        color = theme.error,
                    )
                    is AppUpdateState.Available -> {
                        Text(
                            "${tr("update.available")} ($state.version)",
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.textMuted,
                        )
                        LabelButton(tr("update.action"), "download-simple", { uriHandler.openUri(AppUpdates.RELEASES_URL) }, primary = true)
                    }
                    else -> Unit
                }
            }
        }

        SettingsSection(tr("settings.about.credits")) {
            SettingsItem { Credit("matrix-rust-sdk", "https://github.com/matrix-org/matrix-rust-sdk", tr("settings.about.creditMatrix")) }
            SettingsDivider()
            SettingsItem { Credit("Roboto", "https://fonts.google.com/specimen/Roboto", tr("settings.about.creditRoboto")) }
            SettingsDivider()
            SettingsItem { Credit("RNNoise", "https://github.com/xiph/rnnoise", tr("settings.about.creditRnnoise")) }
        }
    }
    if (showWhatsNew && whatsNew != null) WhatsNewSheet(whatsNew) { showWhatsNew = false }
}

@Composable
private fun NavigationOption(title: String, note: String, selected: Boolean, onSelect: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = WZ.Space.space11)
            .clip(RoundedCornerShape(WZ.Radius.md))
            .clickable(onClick = onSelect)
            .semantics {
                this.selected = selected
                role = Role.RadioButton
            }
            .padding(horizontal = WZ.Space.space2, vertical = WZ.Space.space1),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WZ.Space.space5),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WZ.Space.space1)) {
            Text(
                title,
                style = wizardFont(WZ.FontSize.lg, if (selected) FontWeight.SemiBold else FontWeight.Normal),
                color = theme.textPrimary,
            )
            Text(note, style = wizardFont(WZ.FontSize.sm), color = theme.textMuted)
        }
        if (selected) PhIcon("check", PhWeight.bold, size = WZ.SizeIcon.sm, tint = theme.accent)
    }
}

@Composable
private fun Credit(name: String, url: String, text: String) {
    val accent = theme.accent
    val muted = theme.textMuted
    Text(
        buildAnnotatedString {
            withLink(LinkAnnotation.Url(url, TextLinkStyles(SpanStyle(color = accent)))) { append(name) }
            withStyle(SpanStyle(color = muted)) { append(" $text") }
        },
        style = wizardFont(WZ.FontSize.sm),
    )
}

/** A language's name in that language ("Deutsch", "日本語"), from the system */
private fun languageLabel(code: String): String {
    val locale = Locale.forLanguageTag(code)
    return locale.getDisplayName(locale).replaceFirstChar { it.titlecase(locale) }
}
