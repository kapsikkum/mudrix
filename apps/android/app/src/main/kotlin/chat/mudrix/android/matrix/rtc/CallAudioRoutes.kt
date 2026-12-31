package chat.mudrix.android.matrix.rtc

import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import chat.mudrix.android.MudrixApplication
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

/**
 * Where a call's sound comes out (phone earpiece, speaker, headphones, Bluetooth), switchable during
 * the call. Works on the same communication device as `CallManager.applyAudioDevice`, which sets the
 * output picked in settings when a call starts; a choice made here lasts for the call.
 */
object CallAudioRoutes {
    enum class Kind { earpiece, speaker, wired, bluetooth }

    data class Route(val key: String, val kind: Kind, val name: String?)

    private const val LEGACY_POLL_MILLIS = 1000L
    private val HEADSETS = setOf(
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_HEARING_AID,
    )

    private val context get() = MudrixApplication.instance
    private val audio: AudioManager? get() = context.getSystemService(AudioManager::class.java)

    /** Bumped when devices come and go or the route changes, so readers in composition update */
    private var devicesChanged by mutableIntStateOf(0)

    /** An output was picked during this call (see [reset]) */
    private var chosen = false

    val routes: List<Route>
        get() {
            devicesChanged
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return legacyRoutes()
            val manager = audio ?: return emptyList()
            return manager.availableCommunicationDevices
                .mapNotNull(::route)
                .distinctBy { if (it.kind == Kind.bluetooth) it.key else it.kind.name }
        }

    val current: Route?
        get() {
            devicesChanged
            val manager = audio ?: return null
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val device = manager.communicationDevice?.let(::route) ?: return null
                // Two devices of one kind show as one route (see [routes])
                return routes.firstOrNull { it == device } ?: routes.firstOrNull { it.kind == device.kind && it.kind != Kind.bluetooth }
            }
            @Suppress("DEPRECATION")
            return legacyRoutes().firstOrNull { (it.kind == Kind.speaker) == manager.isSpeakerphoneOn }
        }

    fun select(route: Route) {
        val manager = audio ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            manager.availableCommunicationDevices.firstOrNull { "device:${it.id}" == route.key }?.let(manager::setCommunicationDevice)
        } else {
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = route.kind == Kind.speaker
        }
        chosen = true
        devicesChanged++
    }

    /** Hands the output back to the system when the call ends, so a choice made during it doesn't carry over */
    fun reset() {
        if (!chosen) return
        chosen = false
        val manager = audio ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            manager.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            manager.isSpeakerphoneOn = false
        }
        devicesChanged++
    }

    /** Whether the sound comes out at the ear, kept up to date while collected */
    val atEar: Flow<Boolean> = flow {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val observer = observe()
            try {
                snapshotFlow { current?.kind == Kind.earpiece }.collect { emit(it) }
            } finally {
                observer.close()
            }
        } else {
            // Nothing reports the speaker or Bluetooth being switched before Android 12
            while (true) {
                emit(audio?.let(::legacyAtEar) ?: false)
                delay(LEGACY_POLL_MILLIS)
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun legacyAtEar(manager: AudioManager): Boolean = legacyAtEar(
        hasEarpiece = context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY),
        speaker = manager.isSpeakerphoneOn,
        bluetooth = manager.isBluetoothScoOn,
        outputs = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type },
    )

    /** With the speaker off the sound goes to a connected headset first, and to the earpiece without one */
    internal fun legacyAtEar(hasEarpiece: Boolean, speaker: Boolean, bluetooth: Boolean, outputs: List<Int>): Boolean =
        hasEarpiece && !speaker && !bluetooth && outputs.none { it in HEADSETS }

    /** Watches for outputs being plugged in, paired or switched; close it when done */
    fun observe(): AutoCloseable {
        val manager = audio ?: return AutoCloseable {}
        val handler = Handler(Looper.getMainLooper())
        val callback = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                devicesChanged++
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                devicesChanged++
            }
        }
        manager.registerAudioDeviceCallback(callback, handler)
        val listener = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioManager.OnCommunicationDeviceChangedListener { devicesChanged++ }.also {
                manager.addOnCommunicationDeviceChangedListener(context.mainExecutor, it)
            }
        } else {
            null
        }
        return AutoCloseable {
            manager.unregisterAudioDeviceCallback(callback)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && listener != null) {
                manager.removeOnCommunicationDeviceChangedListener(listener)
            }
        }
    }

    private fun route(device: AudioDeviceInfo): Route? {
        val kind = when (device.type) {
            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> Kind.earpiece
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> Kind.speaker
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET -> Kind.wired
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID -> Kind.bluetooth
            else -> return null
        }
        return Route("device:${device.id}", kind, device.productName.toString().takeIf { kind == Kind.bluetooth })
    }

    private fun legacyRoutes(): List<Route> = listOfNotNull(
        Route("earpiece", Kind.earpiece, null).takeIf { context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY) },
        Route("speaker", Kind.speaker, null),
    )
}
