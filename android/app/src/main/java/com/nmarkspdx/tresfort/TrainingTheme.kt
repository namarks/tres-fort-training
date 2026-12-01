package com.nmarkspdx.tresfort

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Pure ARGB tokens mirroring ios/Shared/BrandPalette.swift and web/src/styles.css.
 * Kept free of Android framework types so ThemeAccessibilityTest can verify WCAG AA
 * contrast on the JVM in both light and dark modes.
 */
internal data class BrandColorTokens(
    val bgTop: Long,
    val bg: Long,
    val surface: Long,
    val surface2: Long,
    val text: Long,
    val muted: Long,
    val dim: Long,
    val accent: Long,
    val onAccent: Long,
    val signal: Long,
    val signalFill: Long,
    val onSignal: Long,
    val done: Long,
    val danger: Long,
    val hero: Long,
    val heroEdge: Long,
    val heroRaised: Long,
    val fortNavy: Long,
    val fortOrange: Long,
    val weekPlanned: Long,
    val fortOrangeText: Long,
    val fortLabel: Long,
    val fortText: Long,
    val fortIdle: Long,
    val categorical: List<Long>,
)

internal object BrandTokens {
    val light = BrandColorTokens(
        bgTop = 0xFFFDFDFE,
        bg = 0xFFF2F6FB,
        surface = 0xFFFDFDFE,
        surface2 = 0xFFE2E9F1,
        text = 0xFF0F1D2F,
        muted = 0xFF525F6F,
        dim = 0xFF989FA8,
        accent = 0xFF23436C,
        onAccent = 0xFFFFFFFF,
        signal = 0xFFC22D0C,
        signalFill = 0xFFEE694F,
        onSignal = 0xFF091628,
        done = 0xFF31693F,
        danger = 0xFFAF3C3A,
        hero = 0xFF15273E,
        heroEdge = 0xFF15273E,
        heroRaised = 0xFF2A4466,
        fortNavy = 0xFF15273E,
        fortOrange = 0xFFED4929,
        weekPlanned = 0xFF798EA8,
        fortOrangeText = 0xFFEE694F,
        fortLabel = 0xFF83A4CE,
        fortText = 0xFFDCE6F2,
        fortIdle = 0xFF2C4362,
        categorical = listOf(0xFF984742, 0xFF676803, 0xFF2B7440, 0xFF057176, 0xFF6D5398, 0xFF8E4771),
    )

    val dark = BrandColorTokens(
        bgTop = 0xFF111F30,
        bg = 0xFF0D1826,
        surface = 0xFF142234,
        surface2 = 0xFF1F3045,
        text = 0xFFF2F5F9,
        muted = 0xFFA8B6C8,
        dim = 0xFF505C6C,
        accent = 0xFF97BAE7,
        onAccent = 0xFF091628,
        signal = 0xFFEC7859,
        signalFill = 0xFFEE694F,
        onSignal = 0xFF091628,
        done = 0xFF82C38F,
        danger = 0xFFEB827B,
        hero = 0xFF1A314E,
        heroEdge = 0xFF314968,
        heroRaised = 0xFF2A4466,
        fortNavy = 0xFF15273E,
        fortOrange = 0xFFED4929,
        weekPlanned = 0xFF556E8E,
        fortOrangeText = 0xFFEE694F,
        fortLabel = 0xFF83A4CE,
        fortText = 0xFFDCE6F2,
        fortIdle = 0xFF2C4362,
        categorical = listOf(0xFFF69B94, 0xFFBBBE67, 0xFF82CB92, 0xFF4ECCD3, 0xFFC2A7F4, 0xFFEA9BC7),
    )
}

@Immutable
internal data class TresFortColors(
    val dark: Boolean,
    val bgTop: Color,
    val bg: Color,
    val surface: Color,
    val surface2: Color,
    val text: Color,
    val muted: Color,
    val dim: Color,
    val accent: Color,
    val onAccent: Color,
    val signal: Color,
    val signalFill: Color,
    val onSignal: Color,
    val done: Color,
    val danger: Color,
    val hero: Color,
    val heroEdge: Color,
    val heroRaised: Color,
    val fortNavy: Color,
    val fortOrange: Color,
    val weekPlanned: Color,
    val fortOrangeText: Color,
    val fortLabel: Color,
    val fortText: Color,
    val fortIdle: Color,
    val categorical: List<Color>,
)

private fun BrandColorTokens.toCompose(dark: Boolean) = TresFortColors(
    dark = dark,
    bgTop = Color(bgTop),
    bg = Color(bg),
    surface = Color(surface),
    surface2 = Color(surface2),
    text = Color(text),
    muted = Color(muted),
    dim = Color(dim),
    accent = Color(accent),
    onAccent = Color(onAccent),
    signal = Color(signal),
    signalFill = Color(signalFill),
    onSignal = Color(onSignal),
    done = Color(done),
    danger = Color(danger),
    hero = Color(hero),
    heroEdge = Color(heroEdge),
    heroRaised = Color(heroRaised),
    fortNavy = Color(fortNavy),
    fortOrange = Color(fortOrange),
    weekPlanned = Color(weekPlanned),
    fortOrangeText = Color(fortOrangeText),
    fortLabel = Color(fortLabel),
    fortText = Color(fortText),
    fortIdle = Color(fortIdle),
    categorical = categorical.map(::Color),
)

private val lightBrandColors = BrandTokens.light.toCompose(dark = false)
private val darkBrandColors = BrandTokens.dark.toCompose(dark = true)

internal val LocalTresFortColors = staticCompositionLocalOf { lightBrandColors }

internal object TresFortTheme {
    val colors: TresFortColors
        @Composable get() = LocalTresFortColors.current
}

// Fonts: Bebas Neue for display names/big figures, JetBrains Mono for tabular numbers.
internal val displayFace = FontFamily(Font(R.font.bebas_neue))
internal val numberFace = FontFamily(Font(R.font.jetbrains_mono_bold))
internal val heroNavy = Color(BrandTokens.light.hero)
internal val onHero = Color(BrandTokens.dark.text)

private fun TresFortColors.toMaterialColorScheme(): ColorScheme = if (dark) {
    darkColorScheme(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = surface2,
        onPrimaryContainer = text,
        secondary = signalFill,
        onSecondary = onSignal,
        secondaryContainer = signal.copy(alpha = 0.14f),
        onSecondaryContainer = signal,
        background = bg,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surface2,
        onSurfaceVariant = muted,
        surfaceContainer = surface,
        surfaceContainerLow = bg,
        surfaceContainerHigh = surface2,
        outline = dim,
        outlineVariant = surface2,
        error = danger,
        onError = onAccent,
    )
} else {
    lightColorScheme(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = surface2,
        onPrimaryContainer = text,
        secondary = signalFill,
        onSecondary = onSignal,
        secondaryContainer = signal.copy(alpha = 0.14f),
        onSecondaryContainer = signal,
        background = bg,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surface2,
        onSurfaceVariant = muted,
        surfaceContainer = surface,
        surfaceContainerLow = bg,
        surfaceContainerHigh = surface2,
        outline = dim,
        outlineVariant = surface2,
        error = danger,
        onError = onAccent,
    )
}

private val tresFortShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(24.dp),
)

@Composable
internal fun TrainingTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val brand = if (darkTheme) darkBrandColors else lightBrandColors
    CompositionLocalProvider(LocalTresFortColors provides brand) {
        MaterialTheme(
            colorScheme = brand.toMaterialColorScheme(),
            shapes = tresFortShapes,
            content = content,
        )
    }
}

/**
 * Inside a hero surface (Today's navy Up next row or a hero card), content resolves
 * dark-mode text/muted/accent tokens over the mode-specific navy fill, matching HeroCard.
 */
@Composable
internal fun HeroContent(content: @Composable () -> Unit) {
    val outer = TresFortTheme.colors
    val heroColors = darkBrandColors.copy(hero = outer.hero, heroEdge = outer.heroEdge)
    CompositionLocalProvider(
        LocalTresFortColors provides heroColors,
        LocalContentColor provides heroColors.text,
    ) {
        content()
    }
}

/** Small uppercase section heading matching Look C `.sec` and iOS `TodaySectionLabel`. */
@Composable
internal fun SectionKicker(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = TresFortTheme.colors.muted,
) {
    Text(
        text = text.uppercase(),
        color = color,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = 1.6.sp,
        lineHeight = 14.sp,
        modifier = modifier.semantics { heading() },
    )
}

/** Look C pill CTA in brand signal orange fill with high-contrast dark navy label. */
@Composable
internal fun SignalPillButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    contentPadding: PaddingValues = PaddingValues(horizontal = 20.dp, vertical = 10.dp),
    content: @Composable RowScope.() -> Unit,
) {
    val colors = TresFortTheme.colors
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        colors = ButtonDefaults.buttonColors(
            containerColor = colors.signalFill,
            contentColor = colors.onSignal,
            disabledContainerColor = colors.surface2,
            disabledContentColor = colors.muted,
        ),
        contentPadding = contentPadding,
        modifier = modifier.defaultMinSize(minWidth = 72.dp, minHeight = 44.dp),
        content = content,
    )
}

/** Standard Look C card container on `surface` with 16dp corners and subtle dark-mode border. */
@Composable
internal fun LookCCard(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val colors = TresFortTheme.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        color = colors.surface,
        border = if (colors.dark) BorderStroke(1.dp, colors.surface2) else null,
        content = content,
    )
}
