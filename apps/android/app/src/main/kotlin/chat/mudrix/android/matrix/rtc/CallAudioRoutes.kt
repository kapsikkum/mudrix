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
import chat.mudrix.android.MudrixApplication

/**
 * Where a call's sound comes out (phone earpiece, speaker, headphones, Bluetooth), switchable during
 * the call. Works on the same communication device as `CallManager.applyAudioDevice`, which sets the
 * output picked in settings when a call starts; a choice made here lasts for the call.
 */
object CallAudioRoutes {
    enum class Kind { earpiece, speaker, wired, bluetooth }

    data class Route(val key: String, val kind: Kind, val name: String?)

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
