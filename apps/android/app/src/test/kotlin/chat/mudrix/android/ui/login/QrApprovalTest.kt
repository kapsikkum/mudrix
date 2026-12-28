package chat.mudrix.android.ui.login

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** [QrApproval]: the QR approval page the server names is opened only when it is a plain https page */
class QrApprovalTest {
    @Test
    fun httpsWithAHostIsSafe() {
        assertTrue(QrApproval.isSafe("https://auth.example.org/approve?code=1"))
        assertTrue(QrApproval.isSafe("HTTPS://Auth.Example.ORG/"))
        assertEquals("https://auth.example.org/approve", QrApproval.safeUrl("  https://auth.example.org/approve  "))
    }

    @Test
    fun anythingElseNeverOpens() {
        for (url in listOf(
            "http://auth.example.org/approve",
            "intent://auth.example.org/approve#Intent;scheme=https;end",
            "intent:foo",
            "javascript:alert(1)",
            "data:text/html,hi",
            "tel:+123",
            "//auth.example.org/approve",
            "https://user@auth.example.org/approve",
            "https://user:pw@auth.example.org/approve",
            "https:///approve",
            "https://exa mple.org/approve",
            "",
            "not a url",
        )) {
            assertFalse("safe wanted refused: $url", QrApproval.isSafe(url))
            assertNull("safe wanted refused: $url", QrApproval.safeUrl(url))
        }
    }
}
