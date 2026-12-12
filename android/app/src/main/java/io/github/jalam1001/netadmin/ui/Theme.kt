package io.github.jalam1001.netadmin.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import io.github.jalam1001.netadmin.Tone

/** The v0.2 dashboard palette (web/css/app.css), light and dark. */
@Immutable
data class AppColors(
    val bg: Color,
    val surface: Color,
    val text: Color,
    val muted: Color,
    val border: Color,
    val accent: Color,
    val accentSoft: Color,
    val good: Color,
    val warn: Color,
    val bad: Color,
    val pending: Color,
) {
    fun tone(t: Tone): Color = when (t) {
        Tone.GOOD -> good
        Tone.WARN -> warn
        Tone.BAD -> bad
        Tone.PENDING -> pending
        Tone.NEUTRAL -> muted
    }
}

private val Light = AppColors(
    bg = Color(0xFFF1F5F9), surface = Color(0xFFFFFFFF), text = Color(0xFF0F172A), muted = Color(0xFF475569),
    border = Color(0xFFCBD5E1), accent = Color(0xFF0369A1), accentSoft = Color(0xFFE0F2FE),
    good = Color(0xFF15803D), warn = Color(0xFFB45309), bad = Color(0xFFB91C1C), pending = Color(0xFF64748B),
)

private val Dark = AppColors(
    bg = Color(0xFF0B1120), surface = Color(0xFF111A2E), text = Color(0xFFE2E8F0), muted = Color(0xFF94A3B8),
    border = Color(0xFF23314D), accent = Color(0xFF38BDF8), accentSoft = Color(0xFF0C2A40),
    good = Color(0xFF4ADE80), warn = Color(0xFFFBBF24), bad = Color(0xFFF87171), pending = Color(0xFF94A3B8),
)

val LocalAppColors = staticCompositionLocalOf { Light }

/** Slightly larger than Material defaults, for reading on a phone at arm's length. */
private val AppTypography = Typography(
    titleLarge = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold),
    titleMedium = TextStyle(fontSize = 19.sp, lineHeight = 26.sp, fontWeight = FontWeight.Bold),
    titleSmall = TextStyle(fontSize = 17.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 17.sp, lineHeight = 25.sp),
    bodyMedium = TextStyle(fontSize = 16.sp, lineHeight = 23.sp),
    bodySmall = TextStyle(fontSize = 15.sp, lineHeight = 21.sp),
    labelLarge = TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
)

@Composable
fun NetAdminTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val c = if (dark) Dark else Light
    val scheme = if (dark) {
        darkColorScheme(primary = c.accent, onPrimary = c.bg, background = c.bg, onBackground = c.text,
            surface = c.surface, onSurface = c.text, onSurfaceVariant = c.muted, outline = c.border,
            secondaryContainer = c.accentSoft, onSecondaryContainer = c.text, error = c.bad)
    } else {
        lightColorScheme(primary = c.accent, onPrimary = Color.White, background = c.bg, onBackground = c.text,
            surface = c.surface, onSurface = c.text, onSurfaceVariant = c.muted, outline = c.border,
            secondaryContainer = c.accentSoft, onSecondaryContainer = c.text, error = c.bad)
    }
    androidx.compose.runtime.CompositionLocalProvider(LocalAppColors provides c) {
        MaterialTheme(colorScheme = scheme, typography = AppTypography, content = content)
    }
}
