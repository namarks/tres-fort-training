package com.nmarkspdx.tresfort.activity

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.numberFace
import java.util.Locale
import kotlin.math.cos
import kotlin.math.min
import kotlinx.serialization.json.*

internal data class ChartPoint(val x: Double, val y: Double, val startsLine: Boolean)

internal fun projectedRoute(route: JsonObject): List<ChartPoint> {
    val latitudes = route["dlat"] as? JsonArray ?: return emptyList()
    val longitudes = route["dlon"] as? JsonArray ?: return emptyList()
    if (latitudes.size != longitudes.size || latitudes.isEmpty()) return emptyList()
    val breaks = (route["breaks"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.intOrNull }.toSet()
    val originLat = (latitudes[0] as? JsonPrimitive)?.doubleOrNull ?: return emptyList()
    val xScale = cos(Math.toRadians(originLat / 1_000_000.0))
    var latitude = 0.0
    var longitude = 0.0
    return latitudes.indices.map { i ->
        val dlat = (latitudes[i] as? JsonPrimitive)?.doubleOrNull ?: return emptyList()
        val dlon = (longitudes[i] as? JsonPrimitive)?.doubleOrNull ?: return emptyList()
        if (i > 0) {
            latitude += dlat
            longitude += when {
                dlon > 180_000_000 -> dlon - 360_000_000
                dlon < -180_000_000 -> dlon + 360_000_000
                else -> dlon
            }
        }
        ChartPoint(longitude * xScale, latitude, i == 0 || i in breaks)
    }
}

@Composable
internal fun RouteChart(route: JsonObject) {
    val points = remember(route) { projectedRoute(route) }
    if (points.isEmpty()) return
    val colors = TresFortTheme.colors
    LookCCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionKicker("Private route")
                Text(
                    text = "N ↑",
                    fontFamily = numberFace,
                    fontSize = 11.sp,
                    color = colors.muted,
                )
            }
            RoutePlot(points = points)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LegendDot(color = colors.done, label = "Start")
                LegendDot(color = colors.signal, label = "Finish")
            }
        }
    }
}

@Composable
private fun LegendDot(color: Color, label: String) {
    val colors = TresFortTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Canvas(Modifier.size(8.dp)) { drawCircle(color) }
        Text(label, style = MaterialTheme.typography.labelSmall, color = colors.muted)
    }
}

@Composable
private fun RoutePlot(points: List<ChartPoint>) {
    val colors = TresFortTheme.colors
    val minX = remember(points) { points.minOf { it.x } }
    val maxX = remember(points) { points.maxOf { it.x } }
    val minY = remember(points) { points.minOf { it.y } }
    val maxY = remember(points) { points.maxOf { it.y } }
    Canvas(
        Modifier
            .fillMaxWidth()
            .height(210.dp)
            .clip(RoundedCornerShape(12.dp))
            .semantics { contentDescription = "Private GPS route. North is up." },
    ) {
        drawRect(colors.bg)
        val pad = 16.dp.toPx()
        val w = (size.width - pad * 2).coerceAtLeast(1f).toDouble()
        val h = (size.height - pad * 2).coerceAtLeast(1f).toDouble()
        val xRange = maxX - minX
        val yRange = maxY - minY
        val scaleX = if (xRange == 0.0) Double.POSITIVE_INFINITY else w / xRange
        val scaleY = if (yRange == 0.0) Double.POSITIVE_INFINITY else h / yRange
        val scale = min(scaleX, scaleY).takeIf { it.isFinite() } ?: 1.0
        val xMid = minX + xRange / 2
        val yMid = minY + yRange / 2

        fun project(p: ChartPoint) = Offset(
            center.x + ((p.x - xMid) * scale).toFloat(),
            center.y - ((p.y - yMid) * scale).toFloat(),
        )

        val path = Path()
        for (point in points) {
            val next = project(point)
            if (point.startsLine) path.moveTo(next.x, next.y) else path.lineTo(next.x, next.y)
        }
        drawPath(
            path = path,
            color = colors.accent,
            style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
        val start = project(points.first())
        val finish = project(points.last())
        drawCircle(colors.surface, radius = 6.dp.toPx(), center = start)
        drawCircle(colors.done, radius = 4.dp.toPx(), center = start)
        if (points.size > 1) {
            drawCircle(colors.surface, radius = 6.dp.toPx(), center = finish)
            drawCircle(colors.signal, radius = 4.dp.toPx(), center = finish)
        }
    }
}

@Composable
internal fun SeriesChart(
    label: String,
    times: JsonArray,
    readings: JsonArray,
    unit: String = "",
    scale: Double = 1.0,
    strokeColor: Color? = null,
) {
    val points = remember(times, readings, scale) {
        var previous = -2
        readings.mapIndexedNotNull { i, value ->
            val t = (times.getOrNull(i) as? JsonPrimitive)?.doubleOrNull
            val y = (value as? JsonPrimitive)?.doubleOrNull?.times(scale)
            if (t == null || y == null || !t.isFinite() || !y.isFinite()) null else {
                val point = ChartPoint(t, y, previous + 1 != i)
                previous = i
                point
            }
        }
    }
    if (points.isEmpty()) return
    val colors = TresFortTheme.colors
    val stroke = strokeColor ?: colors.accent
    val minVal = remember(points) { points.minOf { it.y } }
    val maxVal = remember(points) { points.maxOf { it.y } }
    val avgVal = remember(points) { points.sumOf { it.y } / points.size }
    val suffix = if (unit.isNotEmpty()) " $unit" else ""
    val rangeText = String.format(Locale.getDefault(), "%.1f–%.1f%s", minVal, maxVal, suffix)
    val avgText = String.format(Locale.getDefault(), "avg %.1f", avgVal)

    LookCCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionKicker(label)
                Text(
                    text = "$avgText · $rangeText",
                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                    fontWeight = FontWeight.SemiBold,
                    color = colors.muted,
                )
            }
            SeriesPlot(
                points = points,
                description = "$label, $avgText, range $rangeText",
                strokeColor = stroke,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = duration(points.first().x),
                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                    color = colors.muted,
                )
                Text(
                    text = duration(points.last().x),
                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                    color = colors.muted,
                )
            }
        }
    }
}

@Composable
private fun SeriesPlot(points: List<ChartPoint>, description: String, strokeColor: Color) {
    val colors = TresFortTheme.colors
    val minX = remember(points) { points.minOf { it.x } }
    val maxX = remember(points) { points.maxOf { it.x } }
    val minY = remember(points) { points.minOf { it.y } }
    val maxY = remember(points) { points.maxOf { it.y } }
    Canvas(
        Modifier
            .fillMaxWidth()
            .height(104.dp)
            .clip(RoundedCornerShape(12.dp))
            .semantics { contentDescription = description },
    ) {
        drawRect(colors.bg)
        val padX = 10.dp.toPx()
        val padY = 12.dp.toPx()
        val w = (size.width - padX * 2).coerceAtLeast(1f).toDouble()
        val h = (size.height - padY * 2).coerceAtLeast(1f).toDouble()
        val baseline = size.height - padY
        drawLine(
            color = colors.surface2,
            start = Offset(padX, size.height / 2f),
            end = Offset(size.width - padX, size.height / 2f),
            strokeWidth = 1.dp.toPx(),
        )
        val xRange = maxX - minX
        val yRange = maxY - minY
        val sx = if (xRange == 0.0) 0.0 else w / xRange
        val sy = if (yRange == 0.0) 0.0 else h / yRange

        fun project(p: ChartPoint): Offset {
            val px = if (xRange == 0.0) size.width / 2f else (padX + (p.x - minX) * sx).toFloat()
            val py = if (yRange == 0.0) size.height / 2f else (baseline - (p.y - minY) * sy).toFloat()
            return Offset(px, py)
        }

        val linePath = Path()
        val fillPath = Path()
        var segStart: Offset? = null
        var prevOffset: Offset? = null
        var segCount = 0

        fun finishFillSegment() {
            val start = segStart
            val end = prevOffset
            if (start != null && end != null && segCount > 1) {
                fillPath.lineTo(end.x, baseline)
                fillPath.lineTo(start.x, baseline)
                fillPath.close()
            }
        }

        for (point in points) {
            val next = project(point)
            if (point.startsLine) {
                finishFillSegment()
                linePath.moveTo(next.x, next.y)
                fillPath.moveTo(next.x, next.y)
                drawCircle(strokeColor, radius = 2.dp.toPx(), center = next)
                segStart = next
                segCount = 1
            } else {
                linePath.lineTo(next.x, next.y)
                fillPath.lineTo(next.x, next.y)
                segCount++
            }
            prevOffset = next
        }
        finishFillSegment()

        drawPath(fillPath, color = strokeColor.copy(alpha = 0.14f))
        drawPath(
            path = linePath,
            color = strokeColor,
            style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
    }
}
