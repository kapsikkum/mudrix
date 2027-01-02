package chat.mudrix.android.matrix

import chat.mudrix.android.matrix.SpaceUpgrades.Line
import chat.mudrix.core.SpaceSummary
import chat.mudrix.core.SpaceUpgrade
import chat.mudrix.core.SpaceUpgradeInfo
import chat.mudrix.core.SpaceVersion
import chat.mudrix.core.WizardError
import org.junit.Assert.assertEquals
import org.junit.Test

class SpaceUpgradesTest {
    private val version = SpaceVersion("11", recommended = true, permanentOwner = false)

    private fun info(members: Long = 0, outOfReach: List<String> = emptyList()) =
        SpaceUpgradeInfo("10", listOf(version), null, outOfReach, members, 0)

    private fun space(id: String, vararg replaces: String) =
        SpaceSummary(id = id, name = id, childrenCount = 0, memberCount = 1, replaces = replaces.toList())

    @Test
    fun `the warning only names consequences that apply`() {
        assertEquals(listOf(Line("space.upgrade.confirm")), SpaceUpgrades.warning(info(), version))
        assertEquals(
            listOf(
                Line("space.upgrade.confirm"),
                Line("space.upgrade.confirmMembers"),
                Line("space.upgrade.confirmOwner"),
                Line("space.upgrade.confirmOutOfReach", "A, B"),
            ),
            SpaceUpgrades.warning(info(3, listOf("A", "B")), version.copy(permanentOwner = true)),
        )
    }

    @Test
    fun `a complete upgrade has nothing to tell`() {
        val complete = SpaceUpgrade("!new", emptyList(), emptyList(), finished = true, toInvite = 2)
        assertEquals(emptyList<Line>(), SpaceUpgrades.missing(complete))
        assertEquals(
            listOf(Line("space.upgrade.notMoved", "#a:x"), Line("space.upgrade.outOfReach", "Top"), Line("space.upgrade.finishing")),
            SpaceUpgrades.missing(complete.copy(outOfReach = listOf("Top"), notMoved = listOf("#a:x"), finished = false)),
        )
    }

    @Test
    fun `someone else's upgrade is not shown as a failure of this one`() {
        assertEquals(Line("space.upgrade.errorRunning"), SpaceUpgrades.failure(WizardError("spaceUpgradeRunning", "x")))
        assertEquals(Line("space.upgrade.errorUpgraded"), SpaceUpgrades.failure(WizardError("spaceAlreadyUpgraded", "x")))
        assertEquals(Line("space.upgrade.stopped", "offline"), SpaceUpgrades.failure(WizardError("sdk", "offline")))
    }

    @Test
    fun `what is kept per space follows it to the new one`() {
        val replaced = SpaceUpgrades.replaced(listOf(space("!new", "!older", "!old"), space("!other")))
        assertEquals(mapOf("!older" to "!new", "!old" to "!new"), replaced)
        assertEquals(
            setOf("!new::rooms", "!other::rooms", "home::rooms"),
            SpaceUpgrades.followKeys(setOf("!old::rooms", "!other::rooms", "home::rooms"), replaced),
        )
    }
}
