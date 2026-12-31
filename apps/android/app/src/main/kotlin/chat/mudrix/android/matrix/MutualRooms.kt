package chat.mudrix.android.matrix

import chat.mudrix.core.RoomSummary
import chat.mudrix.core.SpaceNode
import chat.mudrix.core.SpaceSummary

/** A room or space both people are in */
data class MutualEntry(val id: String, val name: String, val avatarUrl: String?)

data class MutualRooms(val rooms: List<MutualEntry>, val spaces: List<MutualEntry>) {
    val isEmpty get() = rooms.isEmpty() && spaces.isEmpty()
}

/** Rooms in common with someone, as the homeserver lists them (MSC2666), matched against the rooms this device knows */
object MutualRoomsLookup {
    /** Joined rooms and top-level spaces among `ids`, by name; direct chats and replaced rooms are left out */
    fun classify(ids: List<String>, rooms: List<RoomSummary>, spaces: List<SpaceSummary>, graph: List<SpaceNode>): MutualRooms {
        val roomsById = rooms.associateBy { it.id }
        val spacesById = spaces.associateBy { it.id }
        val children = graph.flatMap { node -> node.children.map { it.roomId } }.toSet()
        val foundRooms = mutableListOf<MutualEntry>()
        val foundSpaces = mutableListOf<MutualEntry>()
        for (id in ids.distinct()) {
            val space = spacesById[id]
            if (space != null) {
                if (id !in children) foundSpaces += MutualEntry(id, space.name.ifEmpty { id }, space.avatarUrl)
                continue
            }
            val room = roomsById[id] ?: continue
            if (!room.isDirect && !room.isTombstoned && !room.isSpace) {
                foundRooms += MutualEntry(id, room.name?.ifEmpty { null } ?: id, room.avatarUrl)
            }
        }
        val byName = compareBy<MutualEntry, String>(String.CASE_INSENSITIVE_ORDER) { it.name }
        return MutualRooms(foundRooms.sortedWith(byName), foundSpaces.sortedWith(byName))
    }
}
