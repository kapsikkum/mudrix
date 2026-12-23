package chat.mudrix.android.matrix

/** Whole-room mentions: @room, @everyone and @all, as a word of their own */
object RoomMention {
    /** Offered by autocomplete when typing @ */
    val options = listOf("@room", "@everyone", "@all")

    private val pattern = Regex("(?:^|[\\s(])(@(?:room|everyone|all))(?=[\\s).,!?;:]|$)", RegexOption.IGNORE_CASE)

    fun isIn(text: String) = pattern.containsMatchIn(text)

    fun ranges(text: String) = pattern.findAll(text).mapNotNull { it.groups[1]?.range }.toList()
}
