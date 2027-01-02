package chat.mudrix.android.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentScope
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.SeekableTransitionState
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import chat.mudrix.android.ui.theme.theme
import chat.mudrix.android.ui.theme.wizardFont
import chat.mudrix.tokens.WZ
import kotlinx.coroutines.launch
import kotlin.coroutines.cancellation.CancellationException
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeOut
import androidx.compose.animation.fadeIn
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.expandVertically
import androidx.compose.animation.AnimatedVisibility

/** Room the floating tab bar (and call bar) takes at the bottom */
val LocalBottomBarInset = compositionLocalOf { 0.dp }

/** A screen's title bar: a back button, the title (large on top-level screens) and trailing actions */
@Composable
fun WizardTopBar(
    title: String,
    modifier: Modifier = Modifier,
    large: Boolean = false,
    titleContent: (@Composable () -> Unit)? = null,
    collapsed: Boolean = false,
    onBack: (() -> Unit)? = null,
    backLabel: String? = null,
    background: Color = theme.bgPrimary,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Column(modifier.fillMaxWidth().background(background).statusBarsPadding()) {
        Row(
            Modifier.fillMaxWidth().height(WZ.Space.space11).padding(horizontal = WZ.Space.space3),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) {
                BarButton("arrow-left", tr("common.back"), onBack, tint = theme.textPrimary)
            }
            if (titleContent != null) {
                Box(Modifier.weight(1f)) { titleContent() }
            } else {
                val smallTitleAlpha by animateFloatAsState(if (!large || collapsed) 1f else 0f, label = "smallTitle")
                Text(
                    title,
                    Modifier.weight(1f).padding(horizontal = WZ.Space.space3).graphicsLayer { alpha = smallTitleAlpha },
                    style = wizardFont(WZ.FontSize.xl, FontWeight.Normal),
                    color = theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically, content = actions)
        }
        AnimatedVisibility(
            large && !collapsed && titleContent == null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Text(
                title,
                Modifier.padding(horizontal = WZ.Space.space6).padding(bottom = WZ.Space.space3),
                style = wizardFont(WZ.FontSize.display, FontWeight.Bold),
                color = theme.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** An icon button for top bars and toolbars */
@Composable
fun BarButton(
    icon: String,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    weight: PhWeight = PhWeight.regular,
    tint: Color = theme.control,
    size: Dp = WZ.SizeIcon.lg,
    enabled: Boolean = true,
    badge: @Composable (() -> Unit)? = null,
    // A dot sits on the icon's corner; a number is wide enough to hide the icon, so it goes to the button's corner
    badgeInset: Dp = WZ.Space.space5,
) {
    Box(modifier.size(WZ.Space.space11)) {
        Box(
            Modifier.fillMaxSize().clip(CircleShape).clickable(enabled = enabled, onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            PhIcon(icon, weight, size = size, tint = if (enabled) tint else tint.copy(alpha = 0.4f), contentDescription = label)
        }
        if (badge != null) {
            Box(Modifier.align(Alignment.TopEnd).padding(top = badgeInset, end = badgeInset)) { badge() }
        }
    }
}

/** A text button for top bars ("Done", "Cancel", "Save") */
@Composable
fun BarTextButton(text: String, onClick: () -> Unit, enabled: Boolean = true, bold: Boolean = false) {
    TextButton(onClick = onClick, enabled = enabled) {
        Text(
            text,
            style = wizardFont(WZ.FontSize.lg, if (bold) FontWeight.SemiBold else FontWeight.Normal),
            color = if (enabled) theme.control else theme.textMuted,
        )
    }
}

/** A sheet's own title bar: close or back at the start, the title, then actions. Full-screen pages pass `statusBarPadding`. */
@Composable
fun SheetTopBar(
    title: String,
    leading: @Composable RowScope.() -> Unit = {},
    trailing: @Composable RowScope.() -> Unit = {},
    titleContent: (@Composable () -> Unit)? = null,
    statusBarPadding: Boolean = false,
    color: Color = theme.bgPrimary,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(color)
            .then(if (statusBarPadding) Modifier.statusBarsPadding() else Modifier)
            .heightIn(min = WZ.Space.space11)
            .padding(horizontal = WZ.Space.space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, content = leading)
        Box(Modifier.weight(1f).padding(horizontal = WZ.Space.space3)) {
            if (titleContent != null) {
                titleContent()
            } else {
                Text(
                    title,
                    style = wizardFont(WZ.FontSize.xl, FontWeight.Normal),
                    color = theme.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, content = trailing)
    }
}

/**
 * Inside a full-screen [androidx.compose.ui.window.Dialog]: status and navigation bar icons that show on the
 * page. A dialog has a window of its own, which keeps white icons whatever the activity's window uses.
 */
@Composable
fun DialogSystemBars(dark: Boolean = theme.isDark) {
    val view = LocalView.current
    SideEffect {
        val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }
}

/** Closes a sheet or full-screen dialog */
@Composable
fun CloseButton(onClick: () -> Unit) = BarButton("x", tr("common.close"), onClick, tint = theme.textPrimary)

/**
 * A page that slides up over the current screen. The header is only the drag handle (a short bar with
 * small padding): a sheet is closed by swiping down, tapping outside or back, so a row holding just a
 * "Done" button is not needed. Sheet content starts directly under the handle, and a hero image is
 * clipped by the sheet's own rounded corners.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WizardSheet(onDismiss: () -> Unit, dismissOnSwipe: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        // A sheet holding a flow that a stray swipe or a tap outside must not throw away stays up for
        // those: it springs back, and only Back or its own buttons close it
        sheetState = rememberModalBottomSheetState(
            skipPartiallyExpanded = true,
            confirmValueChange = if (dismissOnSwipe) AnySheetValue else NotHidden,
        ),
        containerColor = theme.bgPrimary,
        contentColor = theme.textPrimary,
        dragHandle = {
            Box(
                Modifier
                    .padding(top = 8.dp, bottom = 8.dp)
                    .size(width = 32.dp, height = 4.dp)
                    .clip(CircleShape)
                    .background(theme.border),
            )
        },
    ) {
        WithToasts { Column(Modifier.fillMaxWidth().nestedScroll(KeepFlingInSheet), content = content) }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
private val AnySheetValue: (SheetValue) -> Boolean = { true }

@OptIn(ExperimentalMaterial3Api::class)
private val NotHidden: (SheetValue) -> Boolean = { it != SheetValue.Hidden }

/** The content of a window of its own (a sheet or dialog), with the short messages over it: the app's are behind it */
@Composable
internal fun WithToasts(toastModifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box {
        content()
        CopyToastView(toastModifier.align(Alignment.TopCenter).padding(top = WZ.Space.space2))
    }
}

/** A fling that runs past the end of a list in the sheet stops there instead of bouncing the whole sheet */
private object KeepFlingInSheet : NestedScrollConnection {
    override suspend fun onPostFling(consumed: Velocity, available: Velocity) =
        if (available.y < 0) available else Velocity.Zero
}

/** An item in a menu (long-press menus, "+" menus) */
data class MenuItem(
    val label: String,
    val icon: String? = null,
    val destructive: Boolean = false,
    val divider: Boolean = false,
    val checked: Boolean = false,
    /** False greys the item out and makes it untappable: the action exists but can't be done right now */
    val enabled: Boolean = true,
    val onClick: () -> Unit,
)

@Composable
fun WizardMenu(expanded: Boolean, onDismiss: () -> Unit, items: List<MenuItem>, offset: DpOffset = DpOffset.Zero) {
    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss, offset = offset, containerColor = theme.bgTertiary) {
        items.forEach { item ->
            if (item.divider) HorizontalDivider(color = theme.border)
            val color = (if (item.destructive) theme.danger else theme.textPrimary).let {
                if (item.enabled) it else it.copy(alpha = WZ.Opacity.disabled)
            }
            DropdownMenuItem(
                text = { Text(item.label, style = wizardFont(WZ.FontSize.lg), color = color) },
                leadingIcon = item.icon?.let { { PhIcon(it, tint = color) } },
                trailingIcon = if (item.checked) ({ PhIcon("check", PhWeight.bold, tint = theme.control) }) else null,
                enabled = item.enabled,
                onClick = {
                    onDismiss()
                    item.onClick()
                },
            )
        }
    }
}

/** Asks before something destructive; without a [dismissLabel] there is only one button */
@Composable
fun ConfirmDialog(
    title: String,
    confirmLabel: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    message: String? = null,
    destructive: Boolean = true,
    dismissLabel: String? = tr("common.cancel"),
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = theme.bgTertiary,
        title = { Text(title, style = wizardFont(WZ.FontSize.xl, FontWeight.SemiBold), color = theme.textPrimary) },
        text = message?.let { { Text(it, Modifier.verticalScroll(rememberScrollState()), style = wizardFont(WZ.FontSize.md), color = theme.textMuted) } },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onConfirm()
            }) {
                Text(confirmLabel, color = if (destructive) theme.danger else theme.control, style = wizardFont(WZ.FontSize.lg, FontWeight.SemiBold))
            }
        },
        dismissButton = dismissLabel?.let {
            {
                TextButton(onClick = onDismiss) {
                    Text(it, color = theme.control, style = wizardFont(WZ.FontSize.lg))
                }
            }
        },
    )
}

/**
 * A push/pop page stack whose pop follows the system back gesture as it's dragged. [transitionSpec] can replace the
 * default slide; it is told whether a back gesture is being dragged, when a linear spec keeps up with the finger.
 */
@Composable
fun <T> PredictiveBackStack(
    stack: List<T>,
    onPop: () -> Unit,
    label: String,
    enabled: Boolean = true,
    transitionSpec: (AnimatedContentTransitionScope<List<T>>.(dragging: Boolean) -> ContentTransform)? = null,
    content: @Composable AnimatedContentScope.(List<T>) -> Unit,
) {
    val state = remember { SeekableTransitionState(stack) }
    val scope = rememberCoroutineScope()
    val reducedMotion = rememberReducedMotion()
    var dragging by remember { mutableStateOf(false) }
    // A page keeps its scroll position while others are open on top of it, and forgets it once closed
    val pages = rememberSaveableStateHolder()
    var opened by remember { mutableStateOf(emptySet<String>()) }
    LaunchedEffect(stack) {
        val open = (0..stack.size).mapTo(mutableSetOf()) { pageKey(stack.take(it)) }
        (opened - open).forEach(pages::removeState)
        opened = open
        state.animateTo(stack)
    }
    PredictiveBackHandler(enabled = enabled && stack.isNotEmpty()) { progress ->
        val previous = stack.dropLast(1)
        dragging = true
        try {
            progress.collect { state.seekTo(it.progress, previous) }
            onPop()
        } catch (e: CancellationException) {
            scope.launch { state.animateTo(stack) }
            throw e
        } finally {
            dragging = false
        }
    }
    rememberTransition(state, label).AnimatedContent(
        transitionSpec = {
            when {
                transitionSpec != null -> transitionSpec.invoke(this, dragging)
                reducedMotion -> EnterTransition.None togetherWith ExitTransition.None
                else -> {
                    // Seeking a spring runs ahead of the finger, so a drag gets a linear slide
                    val spec = if (dragging) tween<IntOffset>(300, easing = LinearEasing) else spring(visibilityThreshold = IntOffset.VisibilityThreshold)
                    if (targetState.size >= initialState.size) {
                        slideInHorizontally(spec) { it } togetherWith slideOutHorizontally(spec) { -it / 3 }
                    } else {
                        // The page underneath stays below the one sliding away
                        (slideInHorizontally(spec) { -it / 3 } togetherWith slideOutHorizontally(spec) { it }).apply { targetContentZIndex = -1f }
                    }
                }
            }
        },
        contentKey = { it.size to it.lastOrNull() },
    ) { path ->
        pages.SaveableStateProvider(pageKey(path)) { content(path) }
    }
}

private fun pageKey(path: List<*>) = "${path.size}:${path.lastOrNull()}"
