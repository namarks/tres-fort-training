package com.nmarkspdx.tresfort

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily

// BrandPalette.swift's light and dark pairs. Orange identifies a selection or the next action.
internal val displayFace = FontFamily(Font(R.font.bebas_neue))
internal val heroNavy = Color(0xFF15273E)
internal val onHero = Color(0xFFF2F5F9)
private val light = lightColorScheme(
    primary = Color(0xFF23436C), onPrimary = Color.White,
    secondary = Color(0xFFC22D0C), onSecondary = Color.White,
    secondaryContainer = Color(0xFFC22D0C), onSecondaryContainer = Color.White,
    background = Color(0xFFF2F6FB), onBackground = Color(0xFF0F1D2F),
    surface = Color(0xFFFDFDFE), onSurface = Color(0xFF0F1D2F),
    surfaceVariant = Color(0xFFE2E9F1), onSurfaceVariant = Color(0xFF525F6F),
    surfaceContainer = Color(0xFFFDFDFE), outline = Color(0xFF525F6F), error = Color(0xFFAF3C3A),
)
private val dark = darkColorScheme(
    primary = Color(0xFF97BAE7), onPrimary = Color(0xFF091628),
    secondary = Color(0xFFEC7859), onSecondary = Color(0xFF091628),
    secondaryContainer = Color(0xFFEC7859), onSecondaryContainer = Color(0xFF091628),
    background = Color(0xFF0D1826), onBackground = Color(0xFFF2F5F9),
    surface = Color(0xFF142234), onSurface = Color(0xFFF2F5F9),
    surfaceVariant = Color(0xFF1F3045), onSurfaceVariant = Color(0xFFA8B6C8),
    surfaceContainer = Color(0xFF142234), outline = Color(0xFFA8B6C8), error = Color(0xFFEB827B),
)

@Composable internal fun TrainingTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) dark else light, content = content)
}
