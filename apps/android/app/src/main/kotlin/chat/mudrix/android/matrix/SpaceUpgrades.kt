package chat.mudrix.android.matrix

import chat.mudrix.core.SpaceSummary
import chat.mudrix.core.SpaceUpgrade
import chat.mudrix.core.SpaceUpgradeInfo
import chat.mudrix.core.SpaceVersion
import chat.mudrix.core.WizardError

/** What upgrading a space means for the app: what to say about it, and where the old space's place went */
object SpaceUpgrades {
    /** A translation key with what fills its placeholders */
    data class Line(val key: String, val args: List<String> = emptyList()) {
        constructor(key: String, arg: String) : this(key, listOf(arg))
    }

    /** What the question before an upgrade says, one paragraph per consequence */
    fun warning(info: SpaceUpgradeInfo, version: SpaceVersion): List<Line> = buildList {
        add(Line("space.upgrade.confirm"))
        if (info.members > 0) add(Line("space.upgrade.confirmMembers"))
        if (version.permanentOwner) add(Line("space.upgrade.confirmOwner"))
        if (info.outOfReach.isNotEmpty()) add(Line("space.upgrade.confirmOutOfReach", info.outOfReach.joinToString(", ")))
    }

    /** What an upgrade left behind; nothing when everything came along */
    fun missing(result: SpaceUpgrade): List<Line> = buildList {
        if (result.notMoved.isNotEmpty()) add(Line("space.upgrade.notMoved", result.notMoved.joinToString(", ")))
        if (result.outOfReach.isNotEmpty()) add(Line("space.upgrade.outOfReach", result.outOfReach.joinToString(", ")))
        if (!result.finished) add(Line("space.upgrade.finishing"))
    }

    fun failure(error: Throwable): Line = when ((error as? WizardError)?.code) {
        "spaceUpgradeRunning" -> Line("space.upgrade.errorRunning")
        "spaceAlreadyUpgraded" -> Line("space.upgrade.errorUpgraded")
        else -> Line("space.upgrade.stopped", error.message ?: error.toString())
    }

    /** Upgraded spaces whose replacement is joined, with the id of that one */
    fun replaced(spaces: List<SpaceSummary>): Map<String, String> =
        spaces.flatMap { space -> space.replaces.map { it to space.id } }.toMap()

    /** Keys that start with a space's id, like the closed groups of its list, under the new space's id */
    fun followKeys(keys: Set<String>, replaced: Map<String, String>): Set<String> = keys.mapTo(mutableSetOf()) { key ->
        val id = key.substringBefore("::")
        replaced[id]?.let { it + key.removePrefix(id) } ?: key
    }
}
