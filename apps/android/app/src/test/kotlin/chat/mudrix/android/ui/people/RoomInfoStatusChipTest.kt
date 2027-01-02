package chat.mudrix.android.ui.people

import chat.mudrix.core.HistoryReaders
import org.junit.Assert.assertEquals
import org.junit.Test

class RoomInfoStatusChipTest {
    @Test
    fun `history chips show short labels and keep the full explanation as detail`() {
        assertEquals(
            RoomHistoryChip(
                labelKey = "room.header.historyNewMembersShort",
                detailKey = "room.header.historyNewMembers",
                icon = "clock-counter-clockwise",
            ),
            roomHistoryChip(HistoryReaders.newMembers),
        )
        assertEquals(
            RoomHistoryChip(
                labelKey = "room.header.historyAnyoneShort",
                detailKey = "room.header.historyAnyone",
                icon = "eye",
            ),
            roomHistoryChip(HistoryReaders.anyone),
        )
        assertEquals(
            RoomHistoryChip(
                labelKey = "room.header.historyMembersShort",
                detailKey = "room.header.historyMembers",
                icon = "eye-slash",
            ),
            roomHistoryChip(HistoryReaders.members),
        )
    }
}
