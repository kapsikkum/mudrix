package chat.mudrix.android.ui.settings

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.LifecycleResumeEffect
import chat.mudrix.android.LocalPrefs
import chat.mudrix.android.matrix.ListeningSharing
import chat.mudrix.android.ui.L10n
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.android.ui.tr
import chat.mudrix.android.push.KeepAliveService
import chat.mudrix.android.push.PushMode
import chat.mudrix.android.push.PushProvider
import chat.mudrix.tokens.WZ

/**
 * "Share what I'm listening to": needs Notification access, which this sends the person to Android's settings for.
 * The setting keeps what the person asked for; the switch is on only while the access is there too, and without it
 * the row says so and links to the settings again.
 */
@Composable
internal fun ListeningRow() {
    val context = LocalContext.current
    val prefs = LocalPrefs.current
    var access by remember { mutableStateOf(ListeningSharing.hasAccess(context)) }
    // The access is given and taken away in Android's settings, so look again each time the person comes back
    LifecycleResumeEffect(Unit) {
        access = ListeningSharing.hasAccess(context)
        onPauseOrDispose {}
    }
    // Asked for, but nothing can be shared until Android's Notification access is given
    val needsAccess = prefs.shareListening && !access

    fun openAccessSettings() {
        runCatching {
            context.startActivity(
                android.content.Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        }
    }

    ToggleRow(
        tr("mobile.listening.share"),
        prefs.shareListening && access,
        {
            access = ListeningSharing.hasAccess(context)
            when {
                // The switch already shows off here, so a tap takes the request back; the row below opens the settings
                !it || needsAccess -> prefs.shareListening = false
                else -> {
                    prefs.shareListening = true
                    if (!access) openAccessSettings()
                }
            }
        },
        note = tr("mobile.listening.note"),
    )
    if (needsAccess) {
        Text(
            tr("mobile.listening.needsAccess"),
            Modifier
                .fillMaxWidth()
                .padding(horizontal = WZ.Space.space5)
                .padding(bottom = WZ.Space.space2)
                .semantics { liveRegion = LiveRegionMode.Polite },
            style = wizardFont(WZ.FontSize.sm),
            color = theme.danger,
        )
        SettingsDivider()
        ActionRow(tr("mobile.listening.openAccess"), "arrow-square-out", onClick = ::openAccessSettings)
    }
}

/** Android's name for an installed app (a UnifiedPush distributor is an app package) */
internal fun appLabel(context: Context, packageName: String): String =
    runCatching {
        val info = context.packageManager.getApplicationInfo(packageName, 0)
        context.packageManager.getApplicationLabel(info).toString()
    }.getOrDefault(packageName)

/**
 * How notifications arrive with the app closed: which push mode this build has (Firebase, UnifiedPush or neither) and
 * the "Stay connected" service, which keeps the connection open and posts the notifications itself.
 */
@Composable
internal fun PushDeliverySection() {
    val context = LocalContext.current
    val prefs = LocalPrefs.current
    var refresh by remember { mutableIntStateOf(0) }
    val mode = PushMode.current
    val note = when (mode) {
        PushMode.fcm -> tr("mobile.push.fcmNote")
        PushMode.unifiedpush -> tr("mobile.push.unifiedNote")
        PushMode.keepalive -> tr("mobile.push.keepAliveOnlyNote")
    }
    SettingsSection(tr("mobile.push.title"), note = note) {
        if (mode == PushMode.unifiedpush) {
            val distributors = remember(refresh) { PushProvider.distributors(context) }
            val chosen = remember(refresh) { PushProvider.distributor(context) }
            if (distributors.isEmpty()) {
                SettingsItem {
                    Text(tr("mobile.push.noDistributor"), style = wizardFont(WZ.FontSize.md), color = theme.textMuted)
                }
            } else {
                PickerRow(
                    tr("mobile.push.distributor"),
                    chosen,
                    distributors.map { it to appLabel(context, it) },
                    {
                        if (it != null) {
                            PushProvider.chooseDistributor(context, it)
                            refresh++
                        }
                    },
                )
                val error = PushProvider.lastError(context)
                if (error != null) {
                    SettingsDivider()
                    SettingsItem {
                        Text(
                            L10n.format("mobile.push.failed", error),
                            Modifier.fillMaxWidth().padding(vertical = WZ.Space.space1),
                            style = wizardFont(WZ.FontSize.sm),
                            color = theme.error,
                        )
                    }
                }
            }
            SettingsDivider()
        }
        ToggleRow(
            tr("mobile.push.keepAlive"),
            prefs.keepAlive,
            {
                prefs.keepAlive = it
                KeepAliveService.apply(context)
            },
            note = tr("mobile.push.keepAliveNote"),
        )
    }
}
