package chat.mudrix.android.ui.home

import chat.mudrix.core.RoomSummary

/** The chat that was open last, which the app starts in when the setting asks for it */
internal object LastChat {
    /** The room whose chat [path] shows, also under a thread; null in a list or on a voice room's call page */
    fun shown(path: List<Route>, isVoice: (String) -> Boolean): String? =
        when (val route = path.lastOrNull { it is Route.Room || it is Route.Chat }) {
            is Route.Chat -> route.id
            is Route.Room -> route.id.takeUnless(isVoice)
            else -> null
        }

    /** The [saved] room, unless it was left or archived since */
    fun toOpen(saved: String?, joined: List<RoomSummary>): String? =
        joined.firstOrNull { it.id == saved && !it.isArchived }?.id
}
