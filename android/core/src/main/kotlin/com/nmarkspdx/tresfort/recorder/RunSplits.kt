package com.nmarkspdx.tresfort.recorder

import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.jsonPrimitive

/**
 * Miles or kilometers for the recorder's screen, Lock Screen notification and
 * spoken splits. Uploaded TCX and Health Connect records always carry meters.
 */
@Serializable
enum class RunDistanceUnit(
    val meters: Double,
    val abbreviation: String,
    val title: String,
    val spokenName: String,
) {
    MILES(1_609.344, "mi", "Miles", "mile"),
    KILOMETERS(1_000.0, "km", "Kilometers", "kilometer"),
}

object RunFormat {
    fun duration(seconds: Double): String {
        val total = max(0, seconds.toInt())
        val h = total / 3600
        val m = (total % 3600) / 60
        val s = total % 60
        return if (h > 0) String.format(Locale.ROOT, "%d:%02d:%02d", h, m, s)
        else String.format(Locale.ROOT, "%d:%02d", m, s)
    }

    fun durationMs(ms: Long): String = duration(max(0L, ms) / 1000.0)

    fun distance(meters: Double, unit: RunDistanceUnit): String =
        String.format(Locale.ROOT, "%.2f", max(0.0, meters) / unit.meters)

    fun distanceWithUnit(meters: Double, unit: RunDistanceUnit): String =
        "${distance(meters, unit)} ${unit.abbreviation}"

    /** "8:05" per mile or kilometer, or "–" when there is no valid pace yet. */
    fun pace(secondsPerUnit: Double?): String {
        if (secondsPerUnit == null || !secondsPerUnit.isFinite() || secondsPerUnit <= 0.0 || secondsPerUnit >= 3600.0) {
            return "–"
        }
        val total = secondsPerUnit.roundToInt()
        if (total <= 0 || total >= 3600) return "–"
        return String.format(Locale.ROOT, "%d:%02d", total / 60, total % 60)
    }

    fun paceWithUnit(secondsPerUnit: Double?, unit: RunDistanceUnit): String =
        "${pace(secondsPerUnit)} /${unit.abbreviation}"
}

object RunPace {
    /** Current pace looks back 30 seconds over the active continuous segment. */
    const val CURRENT_WINDOW_MS = 30_000L
    /** A route sample older than 10 seconds means GPS stopped delivering fixes. */
    const val FRESHNESS_MS = 10_000L
    const val MIN_WINDOW_SECONDS = 10.0
    const val MIN_DISTANCE_METERS = 10.0

    fun average(movingSeconds: Double, meters: Double, unit: RunDistanceUnit): Double? {
        if (movingSeconds <= 0.0 || meters < MIN_DISTANCE_METERS) return null
        return movingSeconds / (meters / unit.meters)
    }
}

/** A finished mile or kilometer announced while the run records (iOS RunSplits parity). */
data class RunSplit(
    val number: Int,
    val unit: RunDistanceUnit,
    /** Moving seconds for this split alone. */
    val seconds: Double,
    /** Moving seconds per unit over the whole run so far. */
    val averagePace: Double,
) {
    /** "Mile 3 in 8 32. Average 8 41 a mile." */
    val spokenText: String
        get() {
            val title = unit.spokenName.replaceFirstChar { it.uppercase(Locale.ROOT) }
            return "$title $number in ${spokenPace(seconds)}. Average ${spokenPace(averagePace)} a ${unit.spokenName}."
        }

    companion object {
        /**
         * A pace or split time spoken the way a runner says it: "6 30", "6 oh 5",
         * or "7 minutes" on the minute. Falls back to words under a minute or at
         * an hour and above.
         */
        fun spokenPace(seconds: Double): String {
            val total = max(0, seconds.roundToInt())
            if (total < 60 || total >= 3600) return spoken(seconds)
            val minutes = total / 60
            val rest = total % 60
            return when {
                rest == 0 -> "$minutes minute${if (minutes == 1) "" else "s"}"
                rest < 10 -> "$minutes oh $rest"
                else -> "$minutes $rest"
            }
        }

        fun spoken(seconds: Double): String {
            val total = max(0, seconds.roundToInt())
            val parts = listOf(
                total / 3600 to "hour",
                (total % 3600) / 60 to "minute",
                total % 60 to "second",
            ).filter { it.first > 0 }
                .map { (value, label) -> "$value $label${if (value == 1) "" else "s"}" }
            return if (parts.isEmpty()) "0 seconds" else parts.joinToString(" ")
        }
    }
}

/**
 * Watches cumulative distance and moving time for the next whole mile or
 * kilometer. Starts past splits already completed so a recovered run never
 * announces earlier splits again.
 */
class RunSplitTracker(
    val unit: RunDistanceUnit,
    initialMeters: Double = 0.0,
    initialMovingSeconds: Double = 0.0,
) {
    var completed: Int = (max(0.0, initialMeters) / unit.meters).toInt()
        private set
    private var lastSplitSeconds: Double =
        if (initialMeters > 0.0) initialMovingSeconds * completed * unit.meters / initialMeters else 0.0

    fun update(meters: Double, movingSeconds: Double): RunSplit? {
        val reached = (max(0.0, meters) / unit.meters).toInt()
        if (reached <= completed) return null
        val seconds = (movingSeconds - lastSplitSeconds) / (reached - completed).toDouble()
        completed = reached
        lastSplitSeconds = movingSeconds
        val units = meters / unit.meters
        return RunSplit(
            number = reached,
            unit = unit,
            seconds = max(0.0, seconds),
            averagePace = if (units > 0.0) movingSeconds / units else 0.0,
        )
    }
}

/**
 * Lock-screen / ongoing notification copy matching iOS PR #56 priority:
 * - Freestyle running (or running on after a completed plan) leads with current pace.
 * - Planned step leads with remaining time or distance.
 * - Paused / auto-paused leads with frozen moving time.
 * - Recovery leads with recovery heart rate.
 */
data class RunNotificationContent(
    val title: String,
    val text: String,
    val leadsWithPace: Boolean,
)

fun formatRunNotification(
    run: Run?,
    currentPaceSecPerUnit: Double?,
    heartRate: Int?,
): RunNotificationContent {
    if (run == null) {
        return RunNotificationContent(title = "Très Fort run", text = "Recording", leadsWithPace = false)
    }
    val distance = RunFormat.distanceWithUnit(run.meters, run.unit)
    val clock = RunFormat.durationMs(run.movingMs)
    return when (run.phase) {
        RunPhase.RECOVERY -> RunNotificationContent(
            title = "Recovery heart rate",
            text = heartRate?.let { "$it bpm · $distance" } ?: "Measuring recovery heart rate",
            leadsWithPace = false,
        )
        RunPhase.PAUSED, RunPhase.AUTO_PAUSED -> {
            val status = if (run.phase == RunPhase.AUTO_PAUSED) "Auto-paused" else "Paused"
            val avg = RunPace.average(run.movingMs / 1000.0, run.meters, run.unit)
            val detail = buildList {
                add(distance)
                if (avg != null) add("Avg ${RunFormat.paceWithUnit(avg, run.unit)}")
            }.joinToString(" · ")
            RunNotificationContent(
                title = "$status · $clock",
                text = detail,
                leadsWithPace = false,
            )
        }
        RunPhase.RUNNING -> {
            val step = run.step
            if (step != null) {
                val label = stepLabel(step)
                val remaining = stepRemainingLabel(run, step)
                val targetIsHr = step.target?.get("type")?.jsonPrimitive?.content == "heart_rate"
                val reading = if (targetIsHr) {
                    heartRate?.let { "$it bpm" } ?: "– bpm"
                } else {
                    RunFormat.paceWithUnit(currentPaceSecPerUnit, run.unit)
                }
                RunNotificationContent(
                    title = if (remaining != null) "$label · $remaining left" else label,
                    text = "$reading · $distance · $clock",
                    leadsWithPace = false,
                )
            } else {
                val pace = RunFormat.paceWithUnit(currentPaceSecPerUnit, run.unit)
                val detail = buildList {
                    add(clock)
                    add(distance)
                    heartRate?.let { add("$it bpm") }
                }.joinToString(" · ")
                RunNotificationContent(
                    title = "$pace · Pace",
                    text = detail,
                    leadsWithPace = true,
                )
            }
        }
        RunPhase.FINISHED -> RunNotificationContent(
            title = "Run complete · $clock",
            text = distance,
            leadsWithPace = false,
        )
    }
}

private fun stepLabel(step: Step): String {
    val action = when (step.kind) {
        "warmup" -> "Warm up"
        "cooldown" -> "Cool down"
        "recovery" -> "Recovery"
        else -> "Run"
    }
    return if (step.round != null && step.rounds != null) "$action · Rep ${step.round} of ${step.rounds}" else action
}

private fun stepRemainingLabel(run: Run, step: Step): String? {
    step.duration?.let { total ->
        val elapsedSec = (run.movingMs - run.lapStartMs) / 1000.0
        val left = max(0, ceil(total - elapsedSec).toInt())
        return RunFormat.duration(left.toDouble())
    }
    step.distance?.let { total ->
        val leftMeters = max(0.0, total - (run.meters - run.lapStartMeters))
        return if (run.unit == RunDistanceUnit.MILES && leftMeters >= 400.0) {
            "${RunFormat.distance(leftMeters, RunDistanceUnit.MILES)} mi"
        } else {
            "${leftMeters.roundToInt()} m"
        }
    }
    return null
}
