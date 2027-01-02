package chat.mudrix.android.matrix

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import chat.mudrix.core.LiveLocationView

/** What a running live location says below its title: until when it runs, and how old its place is */
data class LiveLocationStatus(
    val until: Instant,
    /** It ends on another day, so the time alone would mislead */
    val endsAnotherDay: Boolean,
    /** When its last place was sent; null while none has come yet */
    val updated: Long?,
) {
    companion object {
        /** Null once the share has ended */
        fun of(share: LiveLocationView, now: Long, zone: ZoneId = ZoneId.systemDefault()): LiveLocationStatus? {
            if (share.ended) return null
            val until = Instant.ofEpochMilli(share.until)
            return LiveLocationStatus(
                until = until,
                endsAnotherDay = until.atZone(zone).toLocalDate() != Instant.ofEpochMilli(now).atZone(zone).toLocalDate(),
                updated = share.place?.timestamp,
            )
        }
    }
}

/** Links to a place on a map. Kotlin writes a very small number as `1.0E-5`, which map apps don't read. */
object MapLinks {
    private fun number(value: Double) = String.format(Locale.ROOT, "%.6f", value)

    /** For the phone's map app; [label] is already encoded for a link */
    fun geo(lat: Double, lon: Double, label: String = ""): String {
        val place = "${number(lat)},${number(lon)}"
        return "geo:$place?q=$place${if (label.isEmpty()) "" else "($label)"}"
    }

    fun openStreetMap(lat: Double, lon: Double): String {
        val (y, x) = number(lat) to number(lon)
        return "https://www.openstreetmap.org/?mlat=$y&mlon=$x#map=16/$y/$x"
    }
}
