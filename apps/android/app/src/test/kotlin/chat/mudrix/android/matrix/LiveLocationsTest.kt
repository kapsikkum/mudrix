package chat.mudrix.android.matrix

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import chat.mudrix.core.LiveLocationView
import chat.mudrix.core.LivePlace

class LiveLocationsTest {
    private val zone = ZoneId.of("Europe/Berlin")
    private val now = Instant.parse("2027-01-01T13:00:00Z").toEpochMilli()

    private fun share(until: Long = now + 60_000, ended: Boolean = false, place: LivePlace? = null) = LiveLocationView(
        eventId = "\$share",
        userId = "@ash:example.org",
        userName = "Ash",
        isOwn = false,
        startedAt = now - 60_000,
        until = until,
        ended = ended,
        place = place,
    )

    private fun entry(kind: ChatEntry.Kind) = ChatEntry(
        id = "1",
        kind = kind,
        sender = "@ash:example.org",
        senderName = "Ash",
        senderAvatarUrl = null,
        isOwn = false,
        timestamp = Instant.ofEpochMilli(now),
        isSending = false,
        isEdited = false,
        eventId = "\$share",
    )

    @Test
    fun `a running share says when it ends and when its place was sent`() {
        val waiting = LiveLocationStatus.of(share(), now, zone)!!
        assertEquals(now + 60_000, waiting.until.toEpochMilli())
        assertFalse(waiting.endsAnotherDay)
        assertNull(waiting.updated)
        assertEquals(now - 5, LiveLocationStatus.of(share(place = LivePlace(1.0, 2.0, now - 5)), now, zone)?.updated)
    }

    @Test
    fun `a share that ends after midnight here needs its date`() {
        // 23:30 UTC is already the next day in Berlin
        val until = Instant.parse("2027-01-01T23:30:00Z").toEpochMilli()
        assertTrue(LiveLocationStatus.of(share(until), now, zone)!!.endsAnotherDay)
        assertFalse(LiveLocationStatus.of(share(until), now, ZoneId.of("UTC"))!!.endsAnotherDay)
    }

    @Test
    fun `a share that is over says nothing more`() {
        assertNull(LiveLocationStatus.of(share(ended = true), now, zone))
    }

    @Test
    fun `a live location can't be replied to or forwarded`() {
        val live = entry(ChatEntry.Kind.LiveLocation(share()))
        assertFalse(live.canBeRepliedTo)
        assertFalse(live.canBeForwarded)
        assertTrue(live.allowsActions)
        val text = entry(ChatEntry.Kind.Message("hi", isEmote = false, isNotice = false))
        assertTrue(text.canBeRepliedTo)
        assertTrue(text.canBeForwarded)
        assertFalse(entry(ChatEntry.Kind.Redacted).canBeForwarded)
    }

    @Test
    fun `map links hold plain numbers in every language`() {
        val before = Locale.getDefault()
        try {
            Locale.setDefault(Locale.GERMANY)
            assertEquals("geo:0.000010,-151.200000?q=0.000010,-151.200000", MapLinks.geo(0.00001, -151.2))
            assertEquals("geo:1.000000,2.000000?q=1.000000,2.000000(Home)", MapLinks.geo(1.0, 2.0, "Home"))
            assertEquals(
                "https://www.openstreetmap.org/?mlat=0.000010&mlon=-151.200000#map=16/0.000010/-151.200000",
                MapLinks.openStreetMap(0.00001, -151.2),
            )
        } finally {
            Locale.setDefault(before)
        }
    }
}
