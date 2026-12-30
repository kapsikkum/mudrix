package chat.mudrix.android.matrix

import chat.mudrix.core.NotificationMode
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class IncomingCallAlertTest {
    @Test
    fun aMutedRoomKeepsItsCallQuietButAnyOtherRoomMayAlert() {
        assertFalse(incomingCallMayAlert(NotificationMode.mute))
        assertTrue(incomingCallMayAlert(NotificationMode.all))
        assertTrue(incomingCallMayAlert(NotificationMode.mentions))
        assertTrue(incomingCallMayAlert(null))
    }
}
