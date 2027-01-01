package chat.mudrix.android.matrix

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Test

/** How the room list writes the time of a room's latest message; iOS has the same cases in `RoomTimeTests` */
class RecentDayTest {
    private fun day(time: String, today: String, zone: ZoneId = ZoneOffset.UTC) =
        DisplayFormats.recentDay(Instant.parse(time), LocalDate.parse(today), zone)

    @Test
    fun daysAreCalendarDaysNotSteps() {
        // Two minutes apart around midnight, then almost 48 hours apart
        assertEquals(RecentDay.Yesterday, day("2026-12-31T23:59:00Z", "2027-01-01"))
        assertEquals(RecentDay.Today, day("2027-01-01T00:00:00Z", "2027-01-01"))
        assertEquals(RecentDay.Yesterday, day("2026-12-31T00:00:00Z", "2027-01-01"))
    }

    @Test
    fun theWeekdayNamesTheSixDaysBefore() {
        assertEquals(RecentDay.ThisWeek, day("2026-12-30T23:59:59Z", "2027-01-01"))
        assertEquals(RecentDay.ThisWeek, day("2026-12-26T00:00:00Z", "2027-01-01"))
        // Another Friday
        assertEquals(RecentDay.Older, day("2026-12-25T23:59:59Z", "2027-01-01"))
        assertEquals(RecentDay.Older, day("2025-01-01T12:00:00Z", "2027-01-01"))
    }

    @Test
    fun aClockThatIsAheadCountsAsToday() {
        assertEquals(RecentDay.Today, day("2027-01-01T23:00:00Z", "2027-01-01"))
        assertEquals(RecentDay.Today, day("2027-01-02T00:05:00Z", "2027-01-01"))
        assertEquals(RecentDay.Older, day("2027-01-03T00:00:00Z", "2027-01-01"))
    }

    @Test
    fun theTimeZoneDecidesTheDay() {
        val time = "2026-12-31T20:00:00Z"
        assertEquals(RecentDay.Yesterday, day(time, "2027-01-01", ZoneId.of("Europe/London")))
        assertEquals(RecentDay.Today, day(time, "2027-01-01", ZoneId.of("Australia/Brisbane")))
    }

    @Test
    fun aDayWithAClockChangeIsStillOneDay() {
        // 23 and 25 hours long
        val berlin = ZoneId.of("Europe/Berlin")
        assertEquals(RecentDay.Yesterday, day("2026-03-28T23:00:00Z", "2026-03-30", berlin))
        assertEquals(RecentDay.ThisWeek, day("2026-03-28T22:59:00Z", "2026-03-30", berlin))
        assertEquals(RecentDay.Yesterday, day("2026-10-24T22:00:00Z", "2026-10-26", berlin))
        assertEquals(RecentDay.ThisWeek, day("2026-10-24T21:59:00Z", "2026-10-26", berlin))
    }
}
