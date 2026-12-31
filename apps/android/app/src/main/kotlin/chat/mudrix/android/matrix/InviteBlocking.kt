package chat.mudrix.android.matrix

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** "Block all invites" (MSC4380): an account data event the homeserver reads to reject invites */
object InviteBlocking {
    private val blockedCodes = setOf("M_INVITE_BLOCKED", "ORG.MATRIX.MSC4155.INVITE_BLOCKED")

    fun isBlocked(content: JsonElement?): Boolean =
        ((content as? JsonObject)?.get("default_action") as? JsonPrimitive)?.contentOrNull == "block"

    fun content(blocked: Boolean): JsonObject =
        if (blocked) JsonObject(mapOf("default_action" to JsonPrimitive("block"))) else JsonObject(emptyMap())

    fun isBlockedError(errcode: String?): Boolean = errcode != null && errcode.uppercase() in blockedCodes
}
