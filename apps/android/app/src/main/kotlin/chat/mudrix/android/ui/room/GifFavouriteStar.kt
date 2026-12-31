package chat.mudrix.android.ui.room

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import chat.mudrix.android.LocalSession
import chat.mudrix.android.matrix.GifFavourites
import chat.mudrix.android.ui.PhIcon
import chat.mudrix.android.ui.PhWeight
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.touchTarget
import chat.mudrix.android.ui.tr
import chat.mudrix.tokens.WZ

/**
 * The star on a GIF in the chat that saves it to the picker's favourites, like the web's `GifFavouriteButton` and
 * iOS's `GifFavouriteStar`. It is refused when the list is full, as there.
 */
@Composable
internal fun GifFavouriteStar(url: String, modifier: Modifier = Modifier) {
    val client = LocalSession.current.client ?: return
    val favourites = GifFavourites.shared
    val isFavourite = favourites.isFavourite(url)
    val full = GifFavourites.isFull(favourites.urls, adding = url)
    val label = tr(
        when {
            isFavourite -> "composer.removeFavourite"
            full -> "composer.favouritesFull"
            else -> "composer.addFavourite"
        },
    )
    Box(
        modifier
            .touchTarget()
            .size(WZ.Space.space9)
            .clip(CircleShape)
            .alpha(if (full) 0.5f else 1f)
            .background(theme.overlay)
            // Still takes the tap when the list is full, so that doesn't open the picture instead
            .clickable(role = Role.Button) { if (!full) favourites.launchToggle(client, url) },
        contentAlignment = Alignment.Center,
    ) {
        PhIcon(
            "star",
            if (isFavourite) PhWeight.fill else PhWeight.regular,
            WZ.SizeIcon.xs,
            tint = if (isFavourite) theme.warningColor else theme.textOnAccent,
            contentDescription = label,
        )
    }
}
