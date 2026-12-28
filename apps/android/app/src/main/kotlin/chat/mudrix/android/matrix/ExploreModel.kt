package chat.mudrix.android.matrix

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import chat.mudrix.core.PublicRoom
import chat.mudrix.core.MudrixClient

/**
 * What counts as a server worth asking for its public directory (#408), and when a wait counts
 * as a long one. The rules mirror iOS's `ExploreServer`: an address as typed (a scheme, a path
 * and capitals are forgiven), reduced to the server name the directory is asked for, or null
 * when it is not one — so the sheet can say so instead of failing in the request.
 */
object ExploreServer {
    /** How long a roomless load may run before the sheet says it is taking a while */
    const val TAKING_LONG_MS = 4_000L

    fun isTakingLong(loading: Boolean, hasRooms: Boolean, elapsedMs: Long): Boolean =
        loading && !hasRooms && elapsedMs >= TAKING_LONG_MS

    /** The server name (`matrix.org`, `chat.example.org:8448`, `[::1]:8448`) or null */
    fun normalize(input: String): String? {
        var rest = input.trim().lowercase()
        if (rest.isEmpty() || rest.any { it.isWhitespace() || it.isISOControl() }) return null
        if ("://" in rest) {
            val scheme = rest.substringBefore("://")
            if (scheme != "http" && scheme != "https") return null
            rest = rest.substringAfter("://")
        }
        // A pasted address keeps only its authority: no path, query or fragment after it
        rest = rest.substringBefore('/').substringBefore('?').substringBefore('#')
        if (rest.isEmpty() || '@' in rest) return null

        var host = rest
        var port: Int? = null
        if (rest.startsWith("[")) {
            val close = rest.indexOf(']')
            if (close < 0) return null
            host = rest.substring(1, close)
            val tail = rest.substring(close + 1)
            if (tail.isNotEmpty()) {
                if (!tail.startsWith(":")) return null
                port = tail.substring(1).toIntOrNull() ?: return null
            }
            if (':' !in host || host.any { it !in "0123456789abcdef:." }) return null
        } else {
            if (rest.count { it == ':' } > 1) return null
            if (':' in rest) {
                host = rest.substringBefore(':')
                port = rest.substringAfter(':').toIntOrNull() ?: return null
            }
            if (!isCompleteHost(host)) return null
        }
        if (port != null && port !in 1..65535) return null
        val name = if (':' in host && !host.startsWith("[")) "[$host]" else host
        return if (port != null) "$name:$port" else name
    }

    /** Whether a host is finished enough to ask, as on iOS: `matrix.o` is somebody still typing */
    private fun isCompleteHost(host: String): Boolean {
        if (host == "localhost") return true
        if (host.isEmpty() || host.length > 253) return false
        val labels = host.split('.')
        if (labels.all { it.isNotEmpty() && it.all(Char::isDigit) }) {
            return labels.size == 4 && labels.all { (it.toIntOrNull() ?: 256) <= 255 }
        }
        if (labels.size < 2) return false
        if (!labels.all { label ->
                label.length in 1..63 && label.first() != '-' && label.last() != '-' &&
                    label.all { it.isLetterOrDigit() || it == '-' }
            }
        ) {
            return false
        }
        val last = labels.last()
        return last.length >= 2 && last.first().isLetter()
    }
}

/** Pages through a server's public room directory */
class ExploreModel(private val client: MudrixClient, private val scope: CoroutineScope) {
    var rooms by mutableStateOf(listOf<PublicRoom>())
        private set
    var isLoading by mutableStateOf(false)
        private set
    var isAtEnd by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    private var server: String? = null
    private var filter = ""
    private var next: String? = null
    private var searchJob: Job? = null

    fun load(server: String?, filter: String?) {
        this.server = server
        this.filter = filter?.trim() ?: ""
        next = null
        rooms = emptyList()
        isAtEnd = false
        fetch()
    }

    fun loadNextPage() {
        if (isLoading || isAtEnd) return
        fetch()
    }

    private fun fetch() {
        searchJob?.cancel()
        isLoading = true
        error = null
        searchJob = scope.launch {
            try {
                val page = client.publicRoomsPage(filter, server, null, 30, next)
                val known = rooms.map { it.id }.toSet()
                rooms = rooms + page.rooms.filter { it.id !in known }
                next = page.next
                isAtEnd = page.next == null
                isLoading = false
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                error = e.message ?: e.toString()
                isLoading = false
            }
        }
    }
}
