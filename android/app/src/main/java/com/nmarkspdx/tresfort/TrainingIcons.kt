package com.nmarkspdx.tresfort

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

internal enum class TrainingIcon {
    TODAY,
    PLAN,
    ACTIVITY,
    GROUP,
    CALENDAR,
    PLUS,
    ACCOUNT,
    MORE_VERT,
    CHEVRON_RIGHT,
    CHEVRON_LEFT,
    BACK,
    CLOSE,
    CHECK_CIRCLE,
    LIFT,
    RUN,
    SPORT,
    REFRESH,
    MINUS,
    STAR,
}

@Composable
internal fun TrainingGlyph(
    icon: TrainingIcon,
    modifier: Modifier = Modifier,
    size: Dp = 22.dp,
    tint: Color = LocalContentColor.current,
    strokeWidthFactor: Float = 1.9f,
) {
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        val stroke = Stroke(
            width = strokeWidthFactor * u,
            cap = StrokeCap.Round,
            join = StrokeJoin.Round,
        )
        fun pt(x: Float, y: Float) = Offset(x * u, y * u)
        fun line(x1: Float, y1: Float, x2: Float, y2: Float) =
            drawLine(tint, pt(x1, y1), pt(x2, y2), stroke.width, StrokeCap.Round)

        when (icon) {
            TrainingIcon.TODAY, TrainingIcon.LIFT -> {
                // Dumbbell matching Look C Today/lift glyph
                line(6.5f, 12f, 17.5f, 12f)
                drawRoundRect(tint, pt(4.5f, 7f), Size(2.5f * u, 10f * u), CornerRadius(1f * u), style = stroke)
                drawRoundRect(tint, pt(17f, 7f), Size(2.5f * u, 10f * u), CornerRadius(1f * u), style = stroke)
                line(2.5f, 9f, 2.5f, 15f)
                line(21.5f, 9f, 21.5f, 15f)
            }
            TrainingIcon.PLAN -> {
                // Clipboard with list lines
                drawRoundRect(tint, pt(5f, 4.5f), Size(14f * u, 16.5f * u), CornerRadius(2.5f * u), style = stroke)
                drawRoundRect(tint, pt(9f, 2.5f), Size(6f * u, 3.5f * u), CornerRadius(1.2f * u), style = stroke)
                line(8.5f, 10.5f, 15.5f, 10.5f)
                line(8.5f, 14.5f, 15.5f, 14.5f)
                line(8.5f, 18f, 13f, 18f)
            }
            TrainingIcon.ACTIVITY -> {
                // Upward activity trend line on axes
                val path = Path().apply {
                    moveTo(3.5f * u, 17.5f * u)
                    lineTo(8.5f * u, 12.5f * u)
                    lineTo(12.5f * u, 15f * u)
                    lineTo(20f * u, 7f * u)
                }
                drawPath(path, tint, style = stroke)
                line(16.5f, 7f, 20f, 7f)
                line(20f, 7f, 20f, 10.5f)
            }
            TrainingIcon.GROUP -> {
                // Two people
                drawCircle(tint, 3.2f * u, pt(9f, 8.5f), style = stroke)
                drawArc(tint, 190f, 160f, false, pt(3.2f, 14.2f), Size(11.6f * u, 10f * u), style = stroke)
                drawCircle(tint, 2.5f * u, pt(16.5f, 9.5f), style = stroke)
                drawArc(tint, 215f, 125f, false, pt(13f, 15f), Size(8.5f * u, 8.5f * u), style = stroke)
            }
            TrainingIcon.CALENDAR -> {
                drawRoundRect(tint, pt(3.5f, 5f), Size(17f * u, 15.5f * u), CornerRadius(2.5f * u), style = stroke)
                line(3.5f, 10f, 20.5f, 10f)
                line(8f, 3f, 8f, 6.8f)
                line(16f, 3f, 16f, 6.8f)
            }
            TrainingIcon.PLUS -> {
                line(12f, 5f, 12f, 19f)
                line(5f, 12f, 19f, 12f)
            }
            TrainingIcon.ACCOUNT -> {
                drawCircle(tint, 9.2f * u, pt(12f, 12f), style = stroke)
                drawCircle(tint, 3f * u, pt(12f, 9.2f), style = stroke)
                drawArc(tint, 205f, 130f, false, pt(6.5f, 14.5f), Size(11f * u, 9f * u), style = stroke)
            }
            TrainingIcon.MORE_VERT -> {
                drawCircle(tint, 1.5f * u, pt(12f, 5.5f))
                drawCircle(tint, 1.5f * u, pt(12f, 12f))
                drawCircle(tint, 1.5f * u, pt(12f, 18.5f))
            }
            TrainingIcon.CHEVRON_RIGHT -> {
                val path = Path().apply {
                    moveTo(9.5f * u, 6.5f * u)
                    lineTo(15f * u, 12f * u)
                    lineTo(9.5f * u, 17.5f * u)
                }
                drawPath(path, tint, style = stroke)
            }
            TrainingIcon.CHEVRON_LEFT -> {
                val path = Path().apply {
                    moveTo(14.5f * u, 6.5f * u)
                    lineTo(9f * u, 12f * u)
                    lineTo(14.5f * u, 17.5f * u)
                }
                drawPath(path, tint, style = stroke)
            }
            TrainingIcon.BACK -> {
                line(19.5f, 12f, 5f, 12f)
                val path = Path().apply {
                    moveTo(11f * u, 6f * u)
                    lineTo(5f * u, 12f * u)
                    lineTo(11f * u, 18f * u)
                }
                drawPath(path, tint, style = stroke)
            }
            TrainingIcon.CLOSE -> {
                line(6.5f, 6.5f, 17.5f, 17.5f)
                line(17.5f, 6.5f, 6.5f, 17.5f)
            }
            TrainingIcon.CHECK_CIRCLE -> {
                drawCircle(tint, 10f * u, pt(12f, 12f))
                val check = Path().apply {
                    moveTo(7.8f * u, 12.2f * u)
                    lineTo(10.8f * u, 15.2f * u)
                    lineTo(16.6f * u, 9.2f * u)
                }
                drawPath(check, Color.White, style = Stroke(2.2f * u, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
            TrainingIcon.RUN -> {
                // Runner silhouette
                drawCircle(tint, 2.1f * u, pt(14.5f, 5f), style = stroke)
                val body = Path().apply {
                    moveTo(9f * u, 10f * u)
                    lineTo(13f * u, 8.8f * u)
                    lineTo(17.5f * u, 10.5f * u)
                    moveTo(13f * u, 9.2f * u)
                    lineTo(11.5f * u, 14f * u)
                    lineTo(15.5f * u, 16f * u)
                    lineTo(17f * u, 20f * u)
                    moveTo(11.5f * u, 14f * u)
                    lineTo(7.5f * u, 18.5f * u)
                }
                drawPath(body, tint, style = stroke)
            }
            TrainingIcon.SPORT -> {
                // Activity pulse / star-burst badge
                drawCircle(tint, 8.5f * u, pt(12f, 12f), style = stroke)
                val pulse = Path().apply {
                    moveTo(6.5f * u, 12.5f * u)
                    lineTo(9.5f * u, 12.5f * u)
                    lineTo(11.2f * u, 8.5f * u)
                    lineTo(13.2f * u, 15.5f * u)
                    lineTo(14.8f * u, 12.5f * u)
                    lineTo(17.5f * u, 12.5f * u)
                }
                drawPath(pulse, tint, style = stroke)
            }
            TrainingIcon.REFRESH -> {
                drawArc(tint, -45f, 285f, false, pt(4.5f, 4.5f), Size(15f * u, 15f * u), style = stroke)
                val head = Path().apply {
                    moveTo(15.5f * u, 4.5f * u)
                    lineTo(19.5f * u, 4.5f * u)
                    lineTo(19.5f * u, 8.5f * u)
                }
                drawPath(head, tint, style = stroke)
            }
            TrainingIcon.MINUS -> {
                line(5f, 12f, 19f, 12f)
            }
            TrainingIcon.STAR -> {
                val star = Path().apply {
                    moveTo(12f * u, 3.5f * u)
                    lineTo(14.5f * u, 8.8f * u)
                    lineTo(20.3f * u, 9.6f * u)
                    lineTo(16f * u, 13.7f * u)
                    lineTo(17.1f * u, 19.5f * u)
                    lineTo(12f * u, 16.7f * u)
                    lineTo(6.9f * u, 19.5f * u)
                    lineTo(8f * u, 13.7f * u)
                    lineTo(3.7f * u, 9.6f * u)
                    lineTo(9.5f * u, 8.8f * u)
                    close()
                }
                drawPath(star, tint)
            }
        }
    }
}
