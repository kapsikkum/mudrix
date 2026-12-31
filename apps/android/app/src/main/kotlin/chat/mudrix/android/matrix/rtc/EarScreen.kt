package chat.mudrix.android.matrix.rtc

import android.os.PowerManager
import android.util.Log
import chat.mudrix.android.MudrixApplication
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged

/** Turns the screen off while the phone is held to the ear in a call, so the cheek can't press buttons */
object EarScreen {
    private const val TAG = "WZCALL"

    private val lock: PowerManager.WakeLock? by lazy {
        MudrixApplication.instance.getSystemService(PowerManager::class.java)
            ?.takeIf { it.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK) }
            ?.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "mudrix:call")
            ?.apply { setReferenceCounted(false) }
    }

    /** Holds the lock while in a call with the sound [atEar], and lets go of it however that ends */
    suspend fun follow(inCall: Flow<Boolean>, atEar: Flow<Boolean>, hold: (Boolean) -> Unit = ::hold) {
        inCall.distinctUntilChanged().collectLatest { joined ->
            if (!joined) return@collectLatest
            try {
                atEar.distinctUntilChanged().collect { hold(it) }
            } finally {
                hold(false)
            }
        }
    }

    private fun hold(on: Boolean) {
        // The call goes on without it
        runCatching {
            val lock = lock ?: return
            if (on == lock.isHeld) return
            // After hanging up at the ear the screen stays off until the phone is moved away
            if (on) lock.acquire() else lock.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        }.onFailure { Log.w(TAG, "proximity lock", it) }
    }
}
