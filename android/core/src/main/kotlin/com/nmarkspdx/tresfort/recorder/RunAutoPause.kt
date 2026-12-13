package com.nmarkspdx.tresfort.recorder

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * One second of phone motion while a run records (gravity removed, in g).
 * Steps shake the phone much harder than standing at a light, which GPS speed
 * alone cannot reliably separate from a slow walk or a lagging stop.
 */
data class RunMotionSample(val elapsedMs: Long, val level: Double)

/**
 * Accumulates linear-acceleration readings (m/s^2, gravity removed) into
 * once-a-second RMS levels in g, matching iOS's `AccelerometerRunMotion`.
 */
class RunMotionAccumulator {
    private var sumOfSquares = 0.0
    private var count = 0
    private var windowStartNs: Long? = null

    fun reset() {
        sumOfSquares = 0.0
        count = 0
        windowStartNs = null
    }

    /**
     * Adds one linear-acceleration vector (m/s^2) stamped by sensor nanoseconds
     * and the monotonic wall clock [nowElapsedMs]. Returns a completed sample
     * once at least one second has been accumulated.
     */
    fun add(ax: Double, ay: Double, az: Double, sensorTimestampNs: Long, nowElapsedMs: Long): RunMotionSample? {
        val squaredMps2 = ax * ax + ay * ay + az * az
        if (!squaredMps2.isFinite()) return null
        val start = windowStartNs ?: sensorTimestampNs.also { windowStartNs = it }
        if (sensorTimestampNs < start) {
            // Sensor clock reset; start a fresh window cleanly.
            windowStartNs = sensorTimestampNs
            sumOfSquares = squaredMps2 / STANDARD_GRAVITY_SQUARED
            count = 1
            return null
        }
        sumOfSquares += squaredMps2 / STANDARD_GRAVITY_SQUARED
        count += 1
        if (sensorTimestampNs - start < WINDOW_NS || count <= 0) return null
        val level = sqrt(sumOfSquares / count.toDouble())
        sumOfSquares = 0.0
        count = 0
        windowStartNs = sensorTimestampNs
        return RunMotionSample(nowElapsedMs, level)
    }

    companion object {
        private const val STANDARD_GRAVITY = 9.80665
        private const val STANDARD_GRAVITY_SQUARED = STANDARD_GRAVITY * STANDARD_GRAVITY
        private const val WINDOW_NS = 1_000_000_000L
    }
}

/**
 * Decides when auto-pause pauses and resumes a run, one GPS fix at a time,
 * from GPS fixes and the phone's accelerometer motion (parity with iOS
 * `RunAutoPause.swift`, including fast post-run stops and quiet-pause holding).
 */
class RunAutoPause {
    enum class Motion { STILL, STEPS, UNCLEAR }

    sealed class Change {
        data class Pause(val elapsedMs: Long) : Change()
        data class Resume(val elapsedMs: Long) : Change()
    }

    private val recent = mutableListOf<Fix>()
    private var fastSince: Long? = null
    private var previous: Fix? = null
    private val motionSamples = mutableListOf<RunMotionSample>()

    /** Starts over after any pause or resume. Motion readings are kept. */
    fun reset(clearPrevious: Boolean = false) {
        recent.clear()
        fastSince = null
        if (clearPrevious) previous = null
    }

    /** Adds a once-a-second RMS motion level in g. */
    fun addMotion(sample: RunMotionSample) {
        if (!sample.level.isFinite() || sample.level < 0.0) return
        motionSamples.add(sample)
        motionSamples.sortBy { it.elapsedMs }
        val latest = motionSamples.last().elapsedMs
        motionSamples.removeAll { latest - it.elapsedMs > MOTION_RETENTION_MS }
    }

    private fun motionWindow(elapsedMs: Long): List<Double> =
        motionSamples.mapNotNull { sample ->
            val age = elapsedMs - sample.elapsedMs
            if (age < MOTION_WINDOW_MS && age >= -MOTION_FUTURE_TOLERANCE_MS) sample.level else null
        }

    fun motion(elapsedMs: Long): Motion {
        val levels = motionWindow(elapsedMs)
        if (levels.size < MOTION_MIN_SAMPLES) return Motion.UNCLEAR
        if (levels.all { it <= STILL_LEVEL }) return Motion.STILL
        if (levels.all { it >= STEPS_LEVEL }) return Motion.STEPS
        return Motion.UNCLEAR
    }

    fun motionLevel(elapsedMs: Long): Double? {
        val levels = motionWindow(elapsedMs)
        return if (levels.isEmpty()) null else levels.sum() / levels.size
    }

    /** Whether levels before [elapsedMs] average at or under the quiet line (standing / handling phone). */
    fun quiet(elapsedMs: Long): Boolean {
        val levels = motionWindow(elapsedMs)
        if (levels.size < MOTION_MIN_SAMPLES) return false
        return (levels.sum() / levels.size) <= QUIET_LEVEL
    }

    /**
     * Whether the runner stopped running moments ago: a running level in the
     * last [RUNNING_WINDOW_MS] ms, and the phone quiet over both [elapsedMs]
     * and one second before it.
     */
    fun stoppedRunning(elapsedMs: Long): Boolean {
        if (!quiet(elapsedMs) || !quiet(elapsedMs - 1_000L)) return false
        return motionSamples.any { sample ->
            val age = elapsedMs - sample.elapsedMs
            age <= RUNNING_WINDOW_MS && age >= -MOTION_FUTURE_TOLERANCE_MS && sample.level >= RUNNING_LEVEL
        }
    }

    /** Evaluates a fix while the run is moving. */
    fun running(fix: Fix): Change? {
        previous = fix
        fastSince = null
        val time = fix.elapsedMs
        recent.add(fix)
        recent.removeAll { time - it.elapsedMs > MAX_PAUSE_RETENTION_MS }
        val lastSeconds = windowFixes(time, STILL_WINDOW_MS, STILL_MIN_FIXES)

        // Just stopped running: the GPS speed reading lags by seconds, so only
        // the positions can veto.
        if (stoppedRunning(time) &&
            lastSeconds.size >= STILL_MIN_FIXES &&
            time - lastSeconds.first().elapsedMs >= STILL_MIN_SPAN_MS &&
            positionSpeed(lastSeconds, time) < RESUME_SPEED
        ) {
            return Change.Pause(time)
        }

        val phone = motion(time)
        // Steps mean the runner hasn't stopped, whatever GPS says.
        if (phone == Motion.STEPS) return null

        val still = phone == Motion.STILL
        val fixes = if (still) lastSeconds else windowFixes(time, PAUSE_WINDOW_MS, PAUSE_MIN_FIXES)
        val minFixes = if (still) STILL_MIN_FIXES else PAUSE_MIN_FIXES
        if (fixes.size < minFixes) return null
        val first = fixes.first()
        val span = time - first.elapsedMs
        val validSpeed = fix.speed?.takeIf { it.isFinite() && it >= 0.0 }
        if (span < (if (still) STILL_MIN_SPAN_MS else PAUSE_MIN_SPAN_MS)) return null
        // Not while the latest fix shows the runner off again.
        if (validSpeed != null && validSpeed > RESUME_SPEED) return null

        val moved = positionSpeed(fixes, time)
        if (still) {
            // The speed reading lags a stop and often goes missing while standing,
            // so only the latest reading and the positions can veto.
            val stopped = (validSpeed == null || validSpeed < PAUSE_SPEED) && moved < RESUME_SPEED
            return if (stopped) Change.Pause(time) else null
        }

        val readings = fixes.mapNotNull { it.speed?.takeIf { s -> s.isFinite() && s >= 0.0 } }
        val stopped = if (readings.size >= minFixes) {
            median(readings) < GPS_ONLY_PAUSE_SPEED && moved < RESUME_SPEED
        } else {
            moved < GPS_ONLY_PAUSE_SPEED
        }
        return if (stopped) Change.Pause(time) else null
    }

    /** Evaluates a fix while auto-paused. */
    fun paused(fix: Fix): Change? {
        recent.clear()
        val time = fix.elapsedMs
        var speed = fix.speed?.takeIf { it.isFinite() && it >= 0.0 }
        if (speed == null) {
            val prev = previous
            if (prev == null || time <= prev.elapsedMs) {
                previous = fix
                return null
            }
            speed = haversineMeters(prev, fix) / ((time - prev.elapsedMs) / 1000.0)
            // A jump faster than a sprinter is a bad fix, not the runner setting off.
            if (speed > MAX_RESUME_JUMP_SPEED) {
                previous = fix
                fastSince = null
                return null
            }
        }
        previous = fix

        // A quiet phone hasn't set off, whatever the lagging speed reading says.
        // Standing levels of 0.15 to 0.17 g would otherwise read as steps.
        if (quiet(time)) {
            fastSince = null
            return null
        }

        when (motion(time)) {
            Motion.STILL -> {
                fastSince = null
                return null
            }
            Motion.STEPS -> {
                if (speed > RESUME_SPEED) return Change.Resume(time)
            }
            Motion.UNCLEAR -> Unit
        }

        fastSince = if (speed > RESUME_SPEED) fastSince ?: time else null
        val since = fastSince ?: return null
        return if (time - since >= RESUME_DELAY_MS) Change.Resume(time) else null
    }

    /**
     * Prefers all fixes inside [windowMs] (standard 1 Hz cadence), and when GPS
     * delivers fixes more slowly (e.g. every 2–3 seconds) falls back to the
     * last [minFixes] fixes retained within [MAX_PAUSE_RETENTION_MS].
     */
    private fun windowFixes(time: Long, windowMs: Long, minFixes: Int): List<Fix> {
        val inWindow = recent.filter { time - it.elapsedMs <= windowMs }
        return if (inWindow.size >= minFixes) inWindow else recent.takeLast(minFixes)
    }

    companion object {
        const val PAUSE_SPEED = 0.8
        const val GPS_ONLY_PAUSE_SPEED = 0.4
        const val PAUSE_WINDOW_MS = 3_000L
        const val MAX_PAUSE_RETENTION_MS = 6_000L
        const val PAUSE_MIN_FIXES = 3
        const val PAUSE_MIN_SPAN_MS = 2_000L
        const val STILL_WINDOW_MS = 2_000L
        const val STILL_MIN_FIXES = 2
        const val STILL_MIN_SPAN_MS = 1_000L
        const val RESUME_SPEED = 1.4
        const val RESUME_DELAY_MS = 2_000L
        const val MAX_RESUME_JUMP_SPEED = 12.0

        const val MOTION_WINDOW_MS = 2_000L
        const val MOTION_MIN_SAMPLES = 2
        const val STILL_LEVEL = 0.1
        const val STEPS_LEVEL = 0.15
        const val QUIET_LEVEL = 0.17
        const val RUNNING_LEVEL = 0.8
        const val RUNNING_WINDOW_MS = 8_000L
        const val MOTION_FUTURE_TOLERANCE_MS = 500L
        const val MOTION_RETENTION_MS = 30_000L

        fun positionSpeed(fixes: List<Fix>, untilMs: Long): Double {
            val first = fixes.firstOrNull() ?: return 0.0
            if (untilMs <= first.elapsedMs) return 0.0
            var meters = 0.0
            for (i in 1 until fixes.size) {
                meters += haversineMeters(fixes[i - 1], fixes[i])
            }
            return meters / ((untilMs - first.elapsedMs) / 1000.0)
        }

        fun median(values: List<Double>): Double {
            if (values.isEmpty()) return Double.NaN
            val sorted = values.sorted()
            val mid = sorted.size / 2
            return if (sorted.size % 2 == 0) (sorted[mid - 1] + sorted[mid]) / 2.0 else sorted[mid]
        }

        internal fun haversineMeters(before: Fix, after: Fix): Double {
            val dy = Math.toRadians(after.lat - before.lat)
            val dx = Math.toRadians(after.lon - before.lon)
            val a = sin(dy / 2).pow(2) +
                cos(Math.toRadians(before.lat)) * cos(Math.toRadians(after.lat)) * sin(dx / 2).pow(2)
            return 12_742_000.0 * asin(sqrt(a.coerceIn(0.0, 1.0)))
        }
    }
}
