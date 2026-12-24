package chat.mudrix.android.ui

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import java.text.BreakIterator
import chat.mudrix.android.matrix.AppPreferences
import chat.mudrix.android.matrix.AvatarPlaceholderStyle
import chat.mudrix.android.ui.theme.MudrixTheme
import chat.mudrix.android.ui.theme.Themes
import chat.mudrix.core.RoomSummary

/** Which of the theme's placeholder colours a key gets (FNV-1a over UTF-16 units, the same as the web) */
fun avatarColorIndex(key: String, count: Int = 8): Int {
    var hash = 0x811c9dc5.toInt()
    for (char in key) {
        hash = hash xor char.code
        hash *= 0x01000193
    }
    return (hash.toUInt() % count.toUInt()).toInt()
}

/** The placeholder colour of an avatar without a picture: by user or room id, or by name when there is none */
fun MudrixTheme.avatarColor(id: String?, name: String): Color {
    val colors = avatarColors
    return colors[avatarColorIndex(id?.takeIf { it.isNotEmpty() } ?: name.ifEmpty { "?" }, colors.size)]
}

/** The id a room's placeholder colour comes from: the other person of a DM, so it matches their own avatar */
val RoomSummary.avatarId: String
    get() = if (isDirect) dmUserId ?: id else id

private fun firstGrapheme(text: String): String? {
    if (text.isEmpty()) return null
    val iterator = BreakIterator.getCharacterInstance()
    iterator.setText(text)
    val end = iterator.next()
    return text.substring(0, if (end == BreakIterator.DONE) text.length else end)
}

/** The first character of a name, whole (an emoji or accented letter stays one), skipping id and alias sigils */
fun avatarLetter(name: String): String {
    val first = firstGrapheme(name.trimStart { it.isWhitespace() || it in "@#!+" }) ?: return "?"
    val upper = first.uppercase()
    return if (firstGrapheme(upper) == upper) upper else first
}

/** The theme in use, outside Compose (notifications, share shortcuts) */
fun placeholderTheme(context: Context, prefs: AppPreferences): MudrixTheme {
    val systemDark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    return Themes.resolve(prefs.effectiveThemeName(systemDark), prefs.customThemes)
}

/**
 * A round placeholder avatar as a bitmap: the Mudrix mark for people when the setting says so,
 * otherwise the name's first letter, on the theme's placeholder colour.
 */
fun placeholderBitmap(theme: MudrixTheme, logo: Boolean, id: String?, name: String, size: Int): Bitmap {
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val radius = size / 2f
    canvas.drawCircle(radius, radius, radius, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = theme.avatarColor(id, name).toArgb() })
    if (logo) {
        val mark = size * 0.58f
        canvas.save()
        canvas.translate((size - mark) / 2, (size - mark) / 2)
        drawMudMark(canvas, mark, android.graphics.Color.WHITE)
        canvas.restore()
    } else {
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = android.graphics.Color.WHITE
            textSize = size * 0.4f
            typeface = if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.DEFAULT, 600, false) else Typeface.DEFAULT_BOLD
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText(avatarLetter(name), radius, radius - (text.descent() + text.ascent()) / 2, text)
    }
    return bitmap
}

/** Whether a person's placeholder shows the Mudrix mark (rooms always show a letter) */
fun AppPreferences.placeholderLogo(person: Boolean): Boolean = person && avatarPlaceholder == AvatarPlaceholderStyle.logo
