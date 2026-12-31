package chat.mudrix.android.ui.room

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import org.junit.Assert.assertEquals
import org.junit.Test

/** The pill of @room, @everyone and @all in messages with formatting */
class RoomMentionPillTest {
    private val pill = SpanStyle(fontWeight = FontWeight.Black)

    private fun pills(build: AnnotatedString.Builder.() -> List<IntRange>): List<String> {
        val text = buildAnnotatedString { pillRoomMentions(pill, except = build()) }
        return text.spanStyles.filter { it.item == pill }.map { text.text.substring(it.start, it.end) }
    }

    @Test
    fun aMentionBesideOrInsideFormattingIsAPill() {
        assertEquals(
            listOf("@room", "@everyone", "@All"),
            pills {
                append("Hey @room, ")
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("@everyone") }
                withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(" and @All") }
                emptyList()
            },
        )
    }

    @Test
    fun codeSpoilersAndLinksKeepTheirLook() {
        assertEquals(
            listOf("@room"),
            pills {
                val start = length
                append("@room")
                val code = start until length
                append(" ")
                withLink(LinkAnnotation.Url("https://example.org")) { append("ask @everyone") }
                append(" @room")
                listOf(code)
            },
        )
    }

    @Test
    fun partOfAWordIsNoMention() {
        assertEquals(
            emptyList<String>(),
            pills {
                append("me")
                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("@room") }
                append(" @roommate")
                emptyList()
            },
        )
    }
}
