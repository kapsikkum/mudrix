package chat.mudrix.android.ui.settings

import android.content.Context
import chat.mudrix.android.ui.room.shareFile
import chat.mudrix.core.CoreInit
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Shares a copy of the core's log file: other apps can only be handed files from the cache folder */
internal suspend fun shareLogs(context: Context) {
    val copy = withContext(Dispatchers.IO) {
        val log = File(CoreInit.logDirectory(context), "mudrix.log")
        val dir = File(context.cacheDir, "logs").apply { mkdirs() }
        File(dir, "mudrix.log").also { copy ->
            if (log.exists()) log.copyTo(copy, overwrite = true) else copy.writeText("")
        }
    }
    shareFile(context, copy, "text/plain")
}
