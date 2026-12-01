package com.nmarkspdx.tresfort.activity

import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.HeroContent
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.member.ReportPanel
import com.nmarkspdx.tresfort.numberFace
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private suspend fun optionalDetail(access: MemberAccess, path: String): JsonObject? = try {
    access.request("GET", path).jsonObject
} catch (e: ApiException) {
    if (e.status == 404) null else throw e
}

private fun formatFullDate(isoDate: String): String = runCatching {
    LocalDate.parse(isoDate).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))
}.getOrDefault(isoDate)

@Composable
internal fun ActivityDetail(
    item: ActivityItem,
    state: JsonObject,
    access: MemberAccess,
    refresh: suspend () -> Unit,
    onDeleted: () -> Unit,
    back: () -> Unit,
) {
    val colors = TresFortTheme.colors
    val row = item.row
    val path = "/api/activities/" + Uri.encode(item.id)
    var stream by remember(item.id) { mutableStateOf<JsonObject?>(null) }
    var routeDetail by remember(item.id) { mutableStateOf<RouteDetailPayload?>(null) }
    var swim by remember(item.id) { mutableStateOf<JsonObject?>(null) }
    var loadingDetail by remember(item.id) { mutableStateOf(item.external) }
    var error by remember(item.id) { mutableStateOf<String?>(null) }
    var attempt by remember(item.id) { mutableIntStateOf(0) }
    var reporting by rememberSaveable(item.id) { mutableStateOf(false) }
    val serverEffort = row.intVal("effort") ?: row.str("effort")?.toIntOrNull()
    var savedEffort by remember(item.id, serverEffort) { mutableStateOf(serverEffort) }
    var saving by remember { mutableStateOf(false) }
    var effortNotice by remember(item.id) { mutableStateOf<String?>(null) }
    var confirmDelete by remember(item.id) { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(access, item.id, attempt) {
        if (!item.external) {
            loadingDetail = false
            return@LaunchedEffect
        }
        loadingDetail = true
        error = null
        var failed = false
        try {
            stream = optionalDetail(access, "$path/streams")?.get("streams") as? JsonObject
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
        try {
            routeDetail = parseRouteDetail(optionalDetail(access, "$path/route"))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
        if (item.sport == "swim") {
            try {
                swim = optionalDetail(access, "$path/swim")?.get("summary") as? JsonObject
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failed = true
            }
        }
        if (failed) error = "Couldn’t load all activity details."
        loadingDetail = false
    }

    val powerSummary = remember(stream) { parsePowerSummary(stream) }
    val cadenceSummary = remember(stream) { parseCadenceSummary(stream) }
    val deletePath = remember(item, routeDetail?.recordingId) {
        deleteEndpointFor(item, routeDetail?.recordingId)
    }

    if (confirmDelete && deletePath != null) {
        AlertDialog(
            onDismissRequest = { if (!deleting) confirmDelete = false },
            containerColor = colors.surface,
            title = {
                Text("Delete this activity?", fontWeight = FontWeight.Bold, color = colors.text)
            },
            text = {
                Text(
                    text = "This permanently removes ${item.title} from your Très Fort history.",
                    color = colors.muted,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !deleting,
                    onClick = {
                        deleting = true
                        error = null
                        scope.launch {
                            try {
                                access.request("DELETE", deletePath)
                                confirmDelete = false
                                onDeleted()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: ApiException) {
                                confirmDelete = false
                                error = e.code?.replace('_', ' ') ?: "Couldn’t delete this activity."
                            } catch (_: Exception) {
                                confirmDelete = false
                                error = "Couldn’t delete this activity. Try again when connected."
                            } finally {
                                deleting = false
                            }
                        }
                    },
                ) {
                    Text(if (deleting) "Deleting…" else "Delete", color = colors.danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(enabled = !deleting, onClick = { confirmDelete = false }) {
                    Text("Cancel", color = colors.accent)
                }
            },
        )
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        item {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                IconButton(
                    onClick = back,
                    modifier = Modifier.semantics { contentDescription = "Back" },
                ) {
                    TrainingGlyph(TrainingIcon.BACK, size = 22.dp, tint = colors.text)
                }
                Text(
                    text = "Activity",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.text,
                )
            }
        }

        // Navy Look C hero header with preserved provider/device attribution
        item {
            HeroContent {
                val heroColors = TresFortTheme.colors
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = heroColors.hero,
                    border = if (colors.dark) BorderStroke(1.dp, heroColors.heroEdge) else null,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = item.source.uppercase(),
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 1.6.sp,
                            color = heroColors.fortLabel,
                            modifier = Modifier.semantics { heading() },
                        )
                        Text(
                            text = item.title,
                            fontFamily = displayFace,
                            fontSize = 38.sp,
                            lineHeight = 40.sp,
                            color = heroColors.text,
                        )
                        Text(
                            text = formatFullDate(item.date),
                            style = MaterialTheme.typography.bodyMedium,
                            color = heroColors.muted,
                        )
                    }
                }
            }
        }

        // Completed lifting workout recap OR activity metrics grid
        if (item.isSession) {
            item { CompletedWorkout(item, state, access) }
        } else {
            val metrics = buildActivityMetrics(item)
            if (metrics.isNotEmpty()) {
                item {
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            metrics.chunked(2).forEach { pair ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    pair.forEach { metric ->
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(
                                                text = metric.label.uppercase(),
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold,
                                                letterSpacing = 1.2.sp,
                                                color = colors.muted,
                                            )
                                            Text(
                                                text = metric.value,
                                                fontFamily = numberFace,
                                                fontSize = 22.sp,
                                                color = colors.text,
                                            )
                                            metric.detail?.let { sub ->
                                                Text(sub, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                            }
                                        }
                                    }
                                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                                }
                            }
                        }
                    }
                }
            }
        }

        // Notes if present
        row.str("notes")?.takeIf { it.isNotBlank() }?.let { note ->
            item {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    SectionKicker("Notes", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = note,
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.text,
                            modifier = Modifier.padding(14.dp),
                        )
                    }
                }
            }
        }

        // Swim summary
        swim?.let { data ->
            item { SwimSummaryCard(data) }
        }

        if (loadingDetail) {
            item {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.accent)
                        Text("Loading route, splits, and telemetry…", style = MaterialTheme.typography.bodySmall, color = colors.muted)
                    }
                }
            }
        }

        error?.let { message ->
            item {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(message, style = MaterialTheme.typography.bodySmall, color = colors.danger, modifier = Modifier.weight(1f))
                        if (item.external) {
                            TextButton(onClick = { attempt++ }) {
                                Text("Retry", color = colors.accent, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }
        }

        // Heart rate recovery (from recorded run /route payload)
        routeDetail?.heartRateRecovery?.let { hrr ->
            item { HeartRateRecoveryCard(hrr) }
        }

        // Recorded-run laps & splits
        val laps = routeDetail?.laps.orEmpty()
        if (laps.isNotEmpty()) {
            item { RunLapsCard(laps) }
        }

        // Ride power zones, best efforts & cadence
        if (powerSummary != null || cadenceSummary != null) {
            item { PowerAndCadenceCard(powerSummary, cadenceSummary) }
        }

        // Private GPS route
        routeDetail?.route?.let { encoded ->
            item { RouteChart(encoded) }
        }

        // Time-series charts
        val series = stream
        if (series != null) {
            val times = series["t"] as? JsonArray
            if (times != null) {
                val seriesSpecs = listOf(
                    SeriesSpec("speed_mps", "Speed", "km/h", 3.6, colors.accent),
                    SeriesSpec("heart_rate", "Heart rate", "bpm", 1.0, colors.signal),
                    SeriesSpec("power_w", "Power", "W", 1.0, colors.categorical[4]),
                    SeriesSpec("cadence_rpm", "Cadence", "rpm", 1.0, colors.categorical[3]),
                    SeriesSpec("elevation_m", "Elevation", "m", 1.0, colors.done),
                )
                for (spec in seriesSpecs) {
                    val ys = series[spec.key] as? JsonArray ?: continue
                    item(key = "series_${spec.key}") {
                        SeriesChart(
                            label = spec.label,
                            times = times,
                            readings = ys,
                            unit = spec.unit,
                            scale = spec.scale,
                            strokeColor = spec.color,
                        )
                    }
                }
            }
        }

        // Perceived effort 1–10 pill picker
        if (item.external) {
            item {
                EffortCard(
                    selected = savedEffort,
                    busy = saving,
                    notice = effortNotice,
                    onSelect = { chosen ->
                        if (saving) return@EffortCard
                        saving = true
                        effortNotice = null
                        scope.launch {
                            try {
                                access.request(
                                    "PUT",
                                    "$path/effort",
                                    buildJsonObject {
                                        put("effort", chosen?.let { JsonPrimitive(it) } ?: JsonNull)
                                    },
                                )
                                savedEffort = chosen
                                effortNotice = if (chosen == null) "Effort cleared." else "Saved · $chosen / 10"
                                try {
                                    refresh()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    // Effort is already saved on server; next sync will pick up.
                                }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                effortNotice = "Couldn’t confirm your effort rating. Retry when connected."
                            } finally {
                                saving = false
                            }
                        }
                    },
                )
            }
        }

        // Problem report (never attaches Garmin/WHOOP data)
        if (item.external) {
            item {
                val eligible = row.str("source") in setOf("healthkit", "health_connect", "fit", "recording", "intervals")
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (!reporting) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "Something look off?",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.text,
                                    )
                                    Text(
                                        text = "Send a private report to Très Fort.",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.muted,
                                    )
                                }
                                TextButton(onClick = { reporting = true }) {
                                    Text("Report", color = colors.accent, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        } else {
                            ReportPanel(
                                access = access,
                                action = { op ->
                                    if (!saving) {
                                        saving = true
                                        scope.launch {
                                            try {
                                                op()
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (_: Exception) {
                                                error = "Couldn’t confirm the report. Please retry."
                                            } finally {
                                                saving = false
                                            }
                                        }
                                    }
                                },
                                busy = saving,
                                activityId = item.id.takeIf { eligible },
                                activityName = item.title.takeIf { eligible },
                            )
                            TextButton(enabled = !saving, onClick = { reporting = false }) {
                                Text("Close report", color = colors.muted)
                            }
                        }
                    }
                }
            }
        }

        // Delete button (manual activities, FIT imports, Tres Fort recorded runs)
        if (deletePath != null) {
            item {
                OutlinedButton(
                    onClick = { confirmDelete = true },
                    enabled = !deleting && !saving,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.danger.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                ) {
                    Text(
                        text = if (deleting) "Deleting…" else "Delete activity",
                        color = colors.danger,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}

private data class MetricCell(val label: String, val value: String, val detail: String? = null)

private data class SeriesSpec(
    val key: String,
    val label: String,
    val unit: String,
    val scale: Double,
    val color: Color,
)

private fun buildActivityMetrics(item: ActivityItem): List<MetricCell> {
    val row = item.row
    val locale = Locale.getDefault()
    val seconds = row.number("moving_time_sec") ?: row.number("elapsed_time_sec")
        ?: row.number("duration_s") ?: row.number("duration_minutes")?.times(60)
    val distanceM = row.number("distance_m")?.takeIf { it > 0 }
    return buildList {
        seconds?.takeIf { it > 0 }?.let { add(MetricCell("Duration", duration(it))) }
        distanceM?.let { add(MetricCell("Distance", String.format(locale, "%.2f km", it / 1000.0))) }
        if (seconds != null && distanceM != null && item.sport in setOf("run", "walk", "hike")) {
            formatPacePerKm(seconds, distanceM)?.let { add(MetricCell("Avg pace", it)) }
        }
        row.number("average_hr")?.takeIf { it > 0 }?.let { avg ->
            val maxDetail = row.number("max_hr")?.takeIf { it > 0 }?.let { "Max ${it.roundToInt()} bpm" }
            add(MetricCell("Avg HR", "${avg.roundToInt()} bpm", maxDetail))
        }
        row.number("average_watts")?.takeIf { it > 0 }?.let { avg ->
            val npDetail = row.number("weighted_avg_watts")?.takeIf { it > 0 }?.let { "NP ${it.roundToInt()} W" }
            add(MetricCell("Avg power", "${avg.roundToInt()} W", npDetail))
        }
        row.number("elevation_gain_m")?.takeIf { it > 0 }?.let {
            add(MetricCell("Elevation", "${it.roundToInt()} m"))
        }
        if (item.isWhoop) {
            // WHOOP strain is never presented as training load.
            row.number("strain")?.takeIf { it > 0 }?.let {
                add(MetricCell("WHOOP strain", String.format(locale, "%.1f", it)))
            }
        } else {
            row.number("effective_load")?.takeIf { it > 0 }?.let {
                add(MetricCell("Training load", it.roundToInt().toString(), row.str("load_method") ?: "provider"))
            }
        }
        row.number("calories")?.takeIf { it > 0 }?.let {
            add(MetricCell("Energy", "${it.roundToInt()} kcal"))
        }
    }
}

@Composable
private fun SwimSummaryCard(data: JsonObject) {
    val colors = TresFortTheme.colors
    val cells = buildList {
        data.str("length_count")?.let { add(MetricCell("Lengths", it)) }
        data.str("strokes")?.let { add(MetricCell("Strokes", it)) }
        data.number("strokes_per_length")?.let {
            add(MetricCell("Strokes / length", String.format(Locale.getDefault(), "%.1f", it)))
        }
        data.number("swolf")?.let {
            add(MetricCell("SWOLF", it.roundToInt().toString()))
        }
    }
    if (cells.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Pool swim", modifier = Modifier.padding(horizontal = 4.dp))
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                cells.chunked(2).forEach { pair ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        pair.forEach { cell ->
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(cell.label.uppercase(), fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                                Text(cell.value, fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                            }
                        }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun HeartRateRecoveryCard(hrr: HeartRateRecovery) {
    val colors = TresFortTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Heart rate recovery", modifier = Modifier.padding(horizontal = 4.dp))
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("AT STOP", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                    Text("${hrr.atStop} bpm", fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                }
                hrr.after60s?.let { hr60 ->
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("60 SEC", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                        Text("$hr60 bpm", fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                        hrr.drop60s?.let { drop ->
                            val label = if (drop >= 0) "−$drop bpm" else "+${-drop} bpm"
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                fontWeight = FontWeight.SemiBold,
                                color = if (drop > 0) colors.done else colors.muted,
                            )
                        }
                    }
                }
                hrr.after120s?.let { hr120 ->
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("120 SEC", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                        Text("$hr120 bpm", fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                        hrr.drop120s?.let { drop ->
                            val label = if (drop >= 0) "−$drop bpm" else "+${-drop} bpm"
                            Text(
                                text = label,
                                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                fontWeight = FontWeight.SemiBold,
                                color = if (drop > 0) colors.done else colors.muted,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RunLapsCard(laps: List<RunLapView>) {
    val colors = TresFortTheme.colors
    val locale = Locale.getDefault()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Laps & splits", modifier = Modifier.padding(horizontal = 4.dp))
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.fillMaxWidth()) {
                laps.forEachIndexed { idx, lap ->
                    if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                    val pace = formatPacePerKm(lap.movingSeconds, lap.distanceMeters)
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = lap.label,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.text,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val sub = buildList {
                                if (lap.distanceMeters >= 10.0) {
                                    add(String.format(locale, "%.2f km", lap.distanceMeters / 1000.0))
                                }
                                lap.avgHr?.let { add("$it bpm") }
                            }.joinToString(" · ")
                            if (sub.isNotEmpty()) {
                                Text(
                                    text = sub,
                                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                    color = colors.muted,
                                )
                            }
                        }
                        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = duration(lap.movingSeconds),
                                fontFamily = numberFace,
                                fontSize = 15.sp,
                                color = colors.text,
                            )
                            pace?.let {
                                Text(
                                    text = it,
                                    style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                    color = colors.accent,
                                    fontWeight = FontWeight.Medium,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PowerAndCadenceCard(power: PowerSummaryView?, cadence: CadenceSummaryView?) {
    val colors = TresFortTheme.colors
    val locale = Locale.getDefault()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker(
            text = if (power != null) "Power & cadence" else "Cadence",
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                val stats = buildList {
                    if (power != null) {
                        add(MetricCell("Avg power", "${power.avgW} W", "Max ${power.maxW} W"))
                        power.normalizedW?.let { np ->
                            val ifDetail = power.intensity?.let { String.format(locale, "IF %.2f", it) }
                            add(MetricCell("Normalized", "$np W", ifDetail))
                        }
                        if (power.workKj > 0) {
                            add(MetricCell("Work", "${power.workKj} kJ", power.ftpW?.let { "FTP $it W" }))
                        }
                    }
                    if (cadence != null) {
                        add(MetricCell("Cadence", "${cadence.avgRpm} rpm", "Max ${cadence.maxRpm} rpm"))
                    }
                }
                stats.chunked(2).forEach { pair ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        pair.forEach { cell ->
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(cell.label.uppercase(), fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                                Text(cell.value, fontFamily = numberFace, fontSize = 20.sp, color = colors.text)
                                cell.detail?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = colors.muted) }
                            }
                        }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }

                // 7-zone proportional time-in-zone bars
                val zones = power?.zones.orEmpty()
                val totalZoneSec = zones.sumOf { it.seconds }
                if (zones.isNotEmpty() && totalZoneSec > 0) {
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("POWER ZONES", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                        val zonePalette = listOf(
                            colors.weekPlanned,
                            colors.done,
                            colors.categorical[3],
                            colors.accent,
                            colors.categorical[1],
                            colors.signal,
                            colors.danger,
                        )
                        zones.forEach { z ->
                            val fraction = (z.seconds.toFloat() / totalZoneSec.toFloat()).coerceIn(0f, 1f)
                            val pct = (fraction * 100f).roundToInt()
                            val barColor = zonePalette.getOrElse(z.zone - 1) { colors.accent }
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "Z${z.zone} · ${z.name}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = colors.text,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = "${duration(z.seconds.toDouble())} ($pct%)",
                                        style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                        color = colors.muted,
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(7.dp)
                                        .clip(CircleShape)
                                        .background(colors.bg),
                                ) {
                                    if (fraction > 0f) {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth(fraction.coerceAtLeast(0.02f))
                                                .fillMaxHeight()
                                                .clip(CircleShape)
                                                .background(barColor),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Best efforts curve
                val bests = power?.best.orEmpty()
                if (bests.isNotEmpty()) {
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("BEST EFFORTS", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            bests.take(4).forEach { best ->
                                Surface(
                                    modifier = Modifier.weight(1f),
                                    shape = RoundedCornerShape(10.dp),
                                    color = colors.bg,
                                ) {
                                    Column(
                                        modifier = Modifier.padding(vertical = 8.dp, horizontal = 6.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = best.lengthLabel,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.muted,
                                        )
                                        Text(
                                            text = "${best.watts}W",
                                            fontFamily = numberFace,
                                            fontSize = 14.sp,
                                            color = colors.text,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EffortCard(
    selected: Int?,
    busy: Boolean,
    notice: String?,
    onSelect: (Int?) -> Unit,
) {
    val colors = TresFortTheme.colors
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SectionKicker("Perceived effort")
            if (selected != null) {
                Text(
                    text = "Clear",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = if (busy) colors.dim else colors.accent,
                    modifier = Modifier.clickable(enabled = !busy) { onSelect(null) }.padding(horizontal = 4.dp, vertical = 2.dp),
                )
            }
        }
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf(1..5, 6..10).forEach { range ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        for (score in range) {
                            val active = selected == score
                            Surface(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(44.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .clickable(enabled = !busy) { onSelect(score) },
                                shape = RoundedCornerShape(10.dp),
                                color = if (active) colors.accent else colors.bg,
                                border = if (active) null else BorderStroke(1.dp, colors.surface2),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Text(
                                        text = score.toString(),
                                        fontFamily = numberFace,
                                        fontSize = 15.sp,
                                        color = if (active) colors.onAccent else colors.text,
                                    )
                                }
                            }
                        }
                    }
                }
                val footer = when {
                    busy -> "Saving…"
                    notice != null -> notice
                    selected != null -> "Rated $selected / 10"
                    else -> "Tap 1 (very easy) to 10 (all-out)."
                }
                Text(footer, style = MaterialTheme.typography.labelSmall, color = colors.muted)
            }
        }
    }
}
