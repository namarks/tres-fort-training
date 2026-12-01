package com.nmarkspdx.tresfort

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.test.Test
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/** Mirrors ios/TresFortTests/ThemeAccessibilityTests.swift for BrandTokens. */
class ThemeAccessibilityTest {
    private val modes = listOf("light" to BrandTokens.light, "dark" to BrandTokens.dark)

    @Test fun enabledTextMeetsWcagAAAcrossSurfaces() {
        for ((name, palette) in modes) {
            val foregrounds = listOf(
                palette.text, palette.muted, palette.accent, palette.signal, palette.done, palette.danger
            ) + palette.categorical
            val backgrounds = listOf(palette.bg, palette.bgTop, palette.surface, palette.surface2)
            for (fg in foregrounds) {
                for (bg in backgrounds) {
                    val ratio = contrast(fg, bg)
                    assertTrue(ratio >= 4.5, "Expected >= 4.5:1 for ${hex(fg)} on ${hex(bg)} ($name), got $ratio")
                }
            }
        }
    }

    @Test fun primaryAndSignalActionsMeetWcagAA() {
        for ((name, palette) in modes) {
            assertTrue(contrast(palette.onAccent, palette.accent) >= 4.5, "onAccent on accent ($name)")
            assertTrue(contrast(palette.bg, palette.accent) >= 4.5, "bg on accent ($name)")
            assertTrue(contrast(palette.onSignal, palette.signalFill) >= 4.5, "onSignal on signalFill ($name)")
        }
    }

    @Test fun heroCardContentAndSignalFillMeetContrast() {
        val darkText = BrandTokens.dark
        val heroForegrounds = listOf(
            darkText.text, darkText.muted, darkText.accent, darkText.signal, darkText.done, darkText.danger
        )
        for ((name, palette) in modes) {
            for (fg in heroForegrounds) {
                val ratio = contrast(fg, palette.hero)
                assertTrue(ratio >= 4.5, "Hero text ${hex(fg)} on ${hex(palette.hero)} ($name) got $ratio")
            }
            assertTrue(contrast(darkText.signalFill, palette.hero) >= 3.0, "signalFill on hero ($name)")
            for (fg in listOf(darkText.text, darkText.muted, darkText.accent)) {
                assertTrue(contrast(fg, palette.heroRaised) >= 4.5, "Hero raised text ${hex(fg)} ($name)")
            }
        }
    }

    @Test fun weekChartAndFortMeetContrast() {
        for ((name, palette) in modes) {
            for (page in listOf(palette.bgTop, palette.bg)) {
                assertTrue(contrast(palette.fortOrange, page) >= 3.0, "fortOrange on page ($name)")
                assertTrue(contrast(palette.weekPlanned, page) >= 3.0, "weekPlanned on page ($name)")
                assertTrue(contrast(palette.signal, page) >= 4.5, "signal on page ($name)")
            }
            for (text in listOf(palette.fortOrangeText, palette.fortLabel, palette.fortText)) {
                assertTrue(contrast(text, palette.fortNavy) >= 4.5, "fort text on navy ($name)")
            }
            assertTrue(contrast(palette.fortOrange, palette.fortNavy) >= 3.0, "fortOrange on navy ($name)")
        }
    }

    @Test fun lightAndDarkResolveDifferently() {
        assertNotEquals(luminance(BrandTokens.light.bg), luminance(BrandTokens.dark.bg))
        assertNotEquals(luminance(BrandTokens.light.accent), luminance(BrandTokens.dark.accent))
        assertNotEquals(BrandTokens.light.hero, BrandTokens.dark.hero)
    }

    private fun contrast(a: Long, b: Long): Double {
        val x = luminance(a)
        val y = luminance(b)
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    private fun luminance(argb: Long): Double {
        val alpha = (argb ushr 24) and 0xFF
        assertTrue(alpha == 0xFFL, "Palette token ${hex(argb)} must be opaque")
        val r = linear(((argb ushr 16) and 0xFF) / 255.0)
        val g = linear(((argb ushr 8) and 0xFF) / 255.0)
        val b = linear((argb and 0xFF) / 255.0)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    private fun linear(channel: Double): Double =
        if (channel <= 0.04045) channel / 12.92 else ((channel + 0.055) / 1.055).pow(2.4)

    private fun hex(argb: Long): String = "#%08X".format(argb)
}
