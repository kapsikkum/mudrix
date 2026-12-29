package chat.mudrix.android.ui.people

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.zIndex
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.ExtendedProfile
import chat.mudrix.android.matrix.ProfileFields
import chat.mudrix.android.ui.cosmetics.CosmeticCatalog
import chat.mudrix.android.ui.cosmetics.EffectOverlay
import chat.mudrix.android.ui.cosmetics.FrameBox
import chat.mudrix.android.ui.cosmetics.PresenceDot
import chat.mudrix.android.ui.cosmetics.rememberEffectIntro
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.core.HomeserverSoftware
import chat.mudrix.tokens.WZ

/**
 * The profile card as others see it: the frame around it, the banner with the avatar and its decoration, the name,
 * Matrix ID and pronouns, status and badges, and the effect playing over all of it. The profile sheet and the
 * cosmetics page's preview both draw this, so what you set up there is what the sheet shows. The nameplate is not on
 * the card; it shows on member and DM rows.
 *
 * [surface] is what the card lies on, inside the frame; the sheet needs none. The slots are what only the sheet has:
 * a button on the banner, more beside the ID, and what comes under the badges.
 */
@Composable
internal fun ProfileSheetCard(
    userId: String,
    name: String,
    avatarUrl: String?,
    extended: ExtendedProfile,
    cosmetics: CosmeticCatalog.Cosmetics?,
    statusText: String?,
    software: HomeserverSoftware?,
    presence: String?,
    modifier: Modifier = Modifier,
    surface: Modifier = Modifier,
    bannerTopEnd: @Composable BoxScope.() -> Unit = {},
    besideId: @Composable RowScope.() -> Unit = {},
    footer: @Composable ColumnScope.() -> Unit = {},
) {
    val prefs = LocalPrefs.current
    val pronouns = extended.pronouns.joinToString(", ")
    val identity = listOf(userId, pronouns).filter { it.isNotEmpty() }.joinToString(" • ")
    FrameBox(cosmetics?.frame.orEmpty(), modifier.fillMaxWidth()) {
        Box(Modifier.fillMaxWidth().then(surface)) {
            Column(Modifier.fillMaxWidth()) {
                // Above the lower part, so the lower half of the avatar that overlaps it is not washed out
                Box(Modifier.fillMaxWidth().zIndex(1f)) {
                    Box(Modifier.fillMaxWidth().aspectRatio(BANNER_RATIO).background(theme.fill)) {
                        ProfileBanner(userId)
                    }
                    bannerTopEnd()
                    Box(
                        Modifier.align(Alignment.BottomStart).padding(start = WZ.Space.space6).offset(y = WZ.SizeAvatar.xl / 2),
                        contentAlignment = Alignment.BottomEnd,
                    ) {
                        AccentAvatar(userId, name, avatarUrl, extended.accent, cosmetics?.decoration)
                        if (prefs.showPresenceDots) {
                            PresenceDot(
                                ProfileFields.effectiveDotPresence(presence, ProfileFields.activeStatus(extended.status)?.mode),
                                WZ.SizeAvatar.xl,
                                Modifier.padding(WZ.Space.space2),
                            )
                        }
                    }
                }
                Column(
                    Modifier
                        .fillMaxWidth()
                        .padding(
                            start = WZ.Space.space6,
                            end = WZ.Space.space6,
                            top = WZ.SizeAvatar.xl / 2 + WZ.Space.space3,
                            bottom = WZ.Space.space4,
                        ),
                    verticalArrangement = Arrangement.spacedBy(WZ.Space.space3),
                ) {
                    Text(
                        name,
                        style = wizardFont(WZ.FontSize.xxl, FontWeight.Bold),
                        color = theme.textPrimary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WZ.Space.space3)) {
                        Text(
                            identity,
                            Modifier.weight(1f, fill = false),
                            style = wizardFont(WZ.FontSize.md),
                            color = theme.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        besideId()
                    }
                    statusText?.let {
                        Text(it, style = wizardFont(WZ.FontSize.md), color = theme.textSecondary)
                    }
                    ProfileBadges(extended.isMudrixUser, software)
                    footer()
                }
            }
            EffectOverlay(cosmetics?.effect, rememberEffectIntro(cosmetics?.effect), Modifier.matchParentSize())
        }
    }
}

/** The software a person's homeserver runs, when the person's settings ask for it to be shown */
@Composable
internal fun rememberHomeserverSoftware(userId: String): HomeserverSoftware? {
    val session = LocalSession.current
    val prefs = LocalPrefs.current
    var software by remember { mutableStateOf<HomeserverSoftware?>(null) }
    LaunchedEffect(userId, prefs.showHomeserverSoftware) {
        software = null
        if (!prefs.showHomeserverSoftware) return@LaunchedEffect
        val server = ProfileFields.serverNameOf(userId).ifEmpty { return@LaunchedEffect }
        software = session.client?.let { c -> runCatching { c.homeserverSoftware(server) }.getOrNull() }
    }
    return software
}
