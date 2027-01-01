package chat.mudrix.android.matrix

import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Test

class OAuthAppInfoTest {
    @Test
    fun theOAuthClientShowsASquareLogoOnTheSameSiteAsTheAppLink() {
        val app = MatrixSession.APP
        val logo = requireNotNull(app.logoUri)
        assertEquals("Mudrix", app.name)
        assertEquals("https://github.com/kapsikkum/mudrix", app.clientUri)
        assertEquals(
            "https://github.com/kapsikkum/mudrix/raw/main/apps/desktop/src-tauri/icons/icon.png",
            logo,
        )
        assertEquals(URI(app.clientUri).host, URI(logo).host)
    }
}
