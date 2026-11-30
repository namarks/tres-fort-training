package com.nmarkspdx.tresfort.activity

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*
import java.util.Locale
import kotlin.math.*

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
    Text("Private route", style = MaterialTheme.typography.titleMedium)
    Plot(points, "GPS route. North is up.", true)
}

@Composable
internal fun SeriesChart(label: String, times: JsonArray, readings: JsonArray) {
    val points = remember(times, readings) {
        var previous = -2
        readings.mapIndexedNotNull { i, value ->
            val t = (times.getOrNull(i) as? JsonPrimitive)?.doubleOrNull
            val y = (value as? JsonPrimitive)?.doubleOrNull
            if (t == null || y == null || !t.isFinite() || !y.isFinite()) null else {
                val point = ChartPoint(t, y, previous + 1 != i)
                previous = i
                point
            }
        }
    }
    if (points.isEmpty()) return
    Text(label, style = MaterialTheme.typography.titleMedium)
    val range = String.format(Locale.getDefault(), "%.1f – %.1f", points.minOf { it.y }, points.maxOf { it.y })
    Plot(points, "$label, $range", false)
    Text("$range  ·  ${duration(points.first().x)} – ${duration(points.last().x)}", style = MaterialTheme.typography.bodySmall)
}

@Composable
private fun Plot(points: List<ChartPoint>, description: String, map: Boolean) {
    val minX = remember(points) { points.minOf { it.x } }
    val maxX = remember(points) { points.maxOf { it.x } }
    val minY = remember(points) { points.minOf { it.y } }
    val maxY = remember(points) { points.maxOf { it.y } }
    val ink = MaterialTheme.colorScheme.onSurface
    val background = MaterialTheme.colorScheme.surfaceVariant
    Canvas(Modifier.fillMaxWidth().height(if (map) 200.dp else 90.dp).semantics { contentDescription = description }) {
        drawRect(background)
        val w = (size.width - 16.dp.toPx()).coerceAtLeast(1f).toDouble()
        val h = (size.height - 16.dp.toPx()).coerceAtLeast(1f).toDouble()
        val xRange = maxX - minX
        val yRange = maxY - minY
        val scaleX = if (xRange == 0.0) Double.POSITIVE_INFINITY else w / xRange
        val scaleY = if (yRange == 0.0) Double.POSITIVE_INFINITY else h / yRange
        val sharedScale = min(scaleX, scaleY).takeIf { it.isFinite() } ?: 1.0
        val sx = if (map) sharedScale else scaleX.takeIf { it.isFinite() } ?: 1.0
        val sy = if (map) sharedScale else scaleY.takeIf { it.isFinite() } ?: 1.0
        val xMid = minX + xRange / 2
        val yMid = minY + yRange / 2
        val path = Path()
        for (point in points) {
            val next = Offset(center.x + ((point.x - xMid) * sx).toFloat(), center.y - ((point.y - yMid) * sy).toFloat())
            if (point.startsLine) {
                path.moveTo(next.x, next.y)
                drawCircle(ink, radius = 1.5.dp.toPx(), center = next)
            } else path.lineTo(next.x, next.y)
        }
        drawPath(path, ink, style = Stroke(width = 2.dp.toPx()))
    }
}
