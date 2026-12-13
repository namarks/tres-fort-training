package com.nmarkspdx.tresfort.recorder

import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlin.math.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
enum class RunPhase { RUNNING, AUTO_PAUSED, PAUSED, RECOVERY, FINISHED }

@Serializable
data class Step(
    val kind: String, val duration: Int?, val distance: Double?, val target: JsonObject?,
    val round: Int? = null, val rounds: Int? = null
) {
    val instruction: String get() {
        val action = when (kind) { "warmup" -> "Warm up"; "cooldown" -> "Cool down"; "recovery" -> "Recover"; else -> "Run" }
        val amount = duration?.let { if (it % 60 == 0) "${it / 60} minutes" else "$it seconds" } ?: "${distance?.roundToInt()} meters"
        return "$action for $amount." + (round?.let { " Round $it of $rounds." } ?: "")
    }
}

fun expandedSteps(raw: JsonElement?): List<Step> {
    if (raw == null || raw == JsonNull) return emptyList()
    val items = if (raw is JsonPrimitive && raw.isString) Json.parseToJsonElement(raw.content).jsonArray else raw.jsonArray
    require(items.size in 1..50)
    return buildList {
        fun addStep(o: JsonObject, round: Int?, rounds: Int?) {
            val kind = o.getValue("kind").jsonPrimitive.content
            val duration = o["duration_s"]?.jsonPrimitive?.int
            val distance = o["distance_m"]?.jsonPrimitive?.double
            require(kind in setOf("warmup", "work", "recovery", "cooldown") && (duration == null) != (distance == null))
            require(duration == null || duration in 1..21600)
            require(distance == null || (distance > 0 && distance <= 100000))
            val target = o["target"] as? JsonObject
            if ("target" in o) {
                requireNotNull(target)
                val (lowKey, highKey, range) = when (target["type"]?.jsonPrimitive?.content) {
                    "pace" -> Triple("fastest_s_per_km", "slowest_s_per_km", 120..1200)
                    "heart_rate" -> Triple("min_bpm", "max_bpm", 40..230)
                    else -> throw IllegalArgumentException("Unknown run target")
                }
                require(target.keys == setOf("type", lowKey, highKey))
                val low = target.getValue(lowKey).jsonPrimitive.int
                val high = target.getValue(highKey).jsonPrimitive.int
                require(low in range && high in range && low <= high)
            }
            require(size < 200)
            add(Step(kind, duration, distance, target, round, rounds))
        }
        for (item in items) {
            val obj = item.jsonObject
            val rounds = obj["repeat"]?.jsonPrimitive?.int
            if (rounds == null) addStep(obj, null, null) else {
                require(rounds in 1..50)
                val group = obj.getValue("steps").jsonArray
                require(group.size in 1..10)
                repeat(rounds) { i -> group.forEach { addStep(it.jsonObject, i + 1, rounds) } }
            }
        }
    }
}

@Serializable
data class RunPause(val start: Long, val end: Long)

@Serializable
data class Run(
    val owner: String, val id: String, val date: String, val start: Long,
    val steps: List<Step>, val autoPause: Boolean, val strap: String? = null,
    val phase: RunPhase = RunPhase.RUNNING, val movingMs: Long = 0,
    val meters: Double = 0.0, val lastEvent: Long = start, val segment: Int = 0,
    val lapStartMs: Long = 0, val lapStartMeters: Double = 0.0,
    val laps: List<JsonObject> = emptyList(), val lapEnds: List<Long> = emptyList(), val lapHrTotal: Long = 0,
    val lapHrCount: Int = 0, val lapHrMax: Int = 0,
    val stoppedAt: Long? = null, val recovery0: Int? = null, val recovery60: Int? = null,
    val recovery120: Int? = null, val climb: Double? = null,
    val uploaded: Boolean = false, val healthExported: Boolean = false,
    // Absent in older checkpoints. Null means the earlier boundaries are unknown.
    val pauses: List<RunPause>? = null, val pauseStartedAt: Long? = null,
    // Absent in older checkpoints; default preserves legacy kilometer behavior on upgrade.
    val unit: RunDistanceUnit = RunDistanceUnit.KILOMETERS,
    val speakSplits: Boolean = true,
) {
    val step get() = steps.getOrNull(laps.size)
    /** Start a pause at the last counted instant. A restarted service may now be minutes later. */
    fun paused(nextPhase: RunPhase, observedAt: Long = lastEvent): Run {
        require(nextPhase == RunPhase.PAUSED || nextPhase == RunPhase.AUTO_PAUSED)
        val known = pauses ?: if (movingMs == 0L || lastEvent - start == movingMs) emptyList() else null
        val since = pauseStartedAt ?: if (pauses == null && movingMs == 0L) start else lastEvent
        return copy(phase = nextPhase, lastEvent = max(lastEvent, observedAt), pauses = known, pauseStartedAt = since)
    }

    fun closePause(end: Long): Run {
        val since = pauseStartedAt ?: return this
        val history = pauses
        val closed = when {
            history == null || since >= end -> history
            history.lastOrNull()?.end == since -> history.dropLast(1) + RunPause(history.last().start, end)
            else -> history + RunPause(since, end)
        }
        return copy(pauses = closed, pauseStartedAt = null)
    }

    /** Health Connect calculates active time from real segment timestamps. GPS gaps alone
     * do not establish pauses: a runner can keep moving while the phone has no fix. */
    fun healthPauses(): List<RunPause>? {
        val end = stoppedAt ?: return null
        if (movingMs <= 0 || end <= start || pauseStartedAt != null) return null
        val history = pauses.orEmpty()
        var active = 0L
        var previous = start
        for (pause in history) {
            if (pause.start < previous || pause.end <= pause.start || pause.end > end) return null
            active += pause.start - previous
            previous = pause.end
        }
        return history.takeIf { active + (end - previous) == movingMs }
    }

    fun endLap(end: String): Run {
        val current = step
        if (steps.isEmpty() || (current == null && (end != "stopped" || movingMs == lapStartMs))) return this
        val lap = buildJsonObject {
            if (current != null) {
                put("kind", current.kind); put("step", laps.size + 1)
                current.duration?.let { put("planned_duration_s", it) }
                current.distance?.let { put("planned_distance_m", it) }
                current.target?.let { put("target", it) }
                current.round?.let { put("round", it) }; current.rounds?.let { put("rounds", it) }
            }
            put("start_s", lapStartMs / 1000.0); put("moving_s", (movingMs - lapStartMs) / 1000.0)
            put("distance_m", meters - lapStartMeters); put("end", end)
            if (lapHrCount > 0) {
                put("avg_hr", (lapHrTotal.toDouble() / lapHrCount).roundToInt())
                put("max_hr", lapHrMax)
            }
        }
        return copy(lapStartMs = movingMs, lapStartMeters = meters, laps = laps + lap, lapEnds = lapEnds + lastEvent,
            lapHrTotal = 0, lapHrCount = 0, lapHrMax = 0)
    }
    companion object {
        fun start(
            owner: String,
            now: Long,
            steps: List<Step>,
            auto: Boolean,
            strap: String?,
            unit: RunDistanceUnit = RunDistanceUnit.KILOMETERS,
            speakSplits: Boolean = true,
        ) = Run(
            owner = owner,
            id = UUID.randomUUID().toString(),
            date = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalDate().toString(),
            start = now,
            steps = steps,
            autoPause = auto,
            strap = strap,
            pauses = emptyList(),
            unit = unit,
            speakSplits = speakSplits,
        )
    }
}

data class RunPoint(val time: Long, val segment: Int, val lat: Double, val lon: Double,
    val altitude: Double?, val hr: Int?, val meters: Double)
data class Fix(val elapsedMs: Long, val lat: Double, val lon: Double, val altitude: Double?,
    val accuracy: Float, val speed: Double?)

private fun distance(before: Fix, after: Fix): Double {
    val dy = Math.toRadians(after.lat - before.lat)
    val dx = Math.toRadians(after.lon - before.lon)
    val a = sin(dy / 2).pow(2) + cos(Math.toRadians(before.lat)) * cos(Math.toRadians(after.lat)) * sin(dx / 2).pow(2)
    return 12_742_000 * asin(sqrt(a.coerceIn(0.0, 1.0)))
}

/** Monotonic time drives the runner. The stable start and event wall timestamps are for TCX only. */
class RunEngine(initial: Run, private var clock: Long) {
    private data class PaceSample(val elapsedMs: Long, val meters: Double)

    var run = if (initial.phase in setOf(RunPhase.PAUSED, RunPhase.AUTO_PAUSED))
        initial.paused(initial.phase) else initial
        private set
    private val epochOffset = initial.lastEvent - clock
    private val autoPause = RunAutoPause()
    private val splitTracker = RunSplitTracker(initial.unit, initial.meters, initial.movingMs / 1000.0)
    private val paceSamples = mutableListOf<PaceSample>()
    private var lastFix: Fix? = null
    private var lastSampleAt = clock - 1
    private var latestHr: Pair<Long, Int>? = null
    private var pressureBase: Double? = null
    private var pace: Double? = null
    private var targetCandidate: String? = null
    private var targetSince = 0L
    private var targetSpoken = ""
    private var lastCue = 0L
    private var lastCountdown = -1
    var announcement: (String) -> Unit = {}
    var beep: () -> Unit = {}

    private fun say(text: String) {
        if (run.speakSplits) announcement(text)
    }

    private fun tickBeep() {
        if (run.speakSplits) beep()
    }

    /** Feeds a once-a-second linear acceleration RMS sample (in g) to auto-pause. */
    fun motion(sample: RunMotionSample) {
        autoPause.addMotion(sample)
    }

    /** Fresh rolling 30-second pace in seconds per km, or null if paused/stale/too short. */
    fun currentPaceSecondsPerKm(now: Long): Double? {
        if (run.phase != RunPhase.RUNNING || paceSamples.isEmpty()) return null
        val last = paceSamples.last()
        if (now - last.elapsedMs > RunPace.FRESHNESS_MS || now < last.elapsedMs) return null
        val windowStart = last.elapsedMs - RunPace.CURRENT_WINDOW_MS
        val first = paceSamples.firstOrNull { it.elapsedMs >= windowStart } ?: return null
        val seconds = (last.elapsedMs - first.elapsedMs) / 1000.0
        val meters = last.meters - first.meters
        if (seconds < RunPace.MIN_WINDOW_SECONDS || meters < RunPace.MIN_DISTANCE_METERS) return null
        return seconds / (meters / 1000.0)
    }

    /** Fresh rolling 30-second pace in seconds per [unit], matching iOS `RunPace.fresh`. */
    fun currentPaceSecondsPerUnit(now: Long, unit: RunDistanceUnit = run.unit): Double? =
        currentPaceSecondsPerKm(now)?.times(unit.meters / 1000.0)

    fun averagePaceSecondsPerUnit(unit: RunDistanceUnit = run.unit): Double? =
        RunPace.average(run.movingMs / 1000.0, run.meters, unit)

    fun tick(now: Long) {
        if (now < clock) return
        val dt = now - clock
        clock = now
        if (run.phase == RunPhase.FINISHED) return
        if (run.phase == RunPhase.RECOVERY) {
            if (now + epochOffset - (run.stoppedAt ?: run.lastEvent) >= 123000) finishRecovery()
            return
        }
        run = run.copy(movingMs = run.movingMs + (if (run.phase == RunPhase.RUNNING) dt else 0L),
            lastEvent = now + epochOffset)
        if (run.movingMs >= 86_400_000) { finish(now); return }
        if (run.phase == RunPhase.RUNNING) checkStep()
    }

    private fun checkStep() {
        val s = run.step ?: return
        val seconds = (run.movingMs - run.lapStartMs) / 1000.0
        val freshPacePerKm = currentPaceSecondsPerKm(clock)
        val estimatedPace = freshPacePerKm ?: pace
        val remaining = (s.duration?.minus(seconds) ?: s.distance?.let { d -> estimatedPace?.let { (d - (run.meters - run.lapStartMeters)) / 1000 * it } })
        if (remaining != null) {
            val n = ceil(remaining).toInt()
            if (n in 1..3 && n != lastCountdown) { lastCountdown = n; tickBeep() }
        }
        if (s.duration?.let { seconds >= it } == true || s.distance?.let { run.meters - run.lapStartMeters >= it } == true) {
            nextStep("completed")
        } else if (seconds >= 30) {
            val target = s.target ?: return
            val type = target["type"]?.jsonPrimitive?.content
            val bounds = if (type == "pace") "fastest_s_per_km" to "slowest_s_per_km" else "min_bpm" to "max_bpm"
            val value = if (type == "pace") freshPacePerKm else currentHr(clock)?.toDouble()
            val min = target[bounds.first]?.jsonPrimitive?.doubleOrNull
            val max = target[bounds.second]?.jsonPrimitive?.doubleOrNull
            if (min == null || max == null || value == null) { targetCandidate = null; return }
            val signal = when {
                value in min..max -> "On target."
                value < min - (if (type == "pace") 5 else 2) -> if (type == "pace") "Ease off." else "Heart rate below target."
                value > max + (if (type == "pace") 5 else 2) -> if (type == "pace") "Below target pace." else "Heart rate above target."
                else -> return
            }
            if (targetCandidate != signal) { targetSince = run.movingMs; targetCandidate = signal }
            if (signal != targetSpoken && run.movingMs - targetSince >= 10000 && run.movingMs - lastCue >= 30000) {
                targetSpoken = signal; lastCue = run.movingMs; say(signal)
            }
        }
    }

    fun nextStep(reason: String) {
        if (run.step == null) return
        run = run.endLap(reason)
        lastCountdown = -1; targetSpoken = "On target."; targetCandidate = null; lastCue = run.movingMs
        say(run.step?.instruction ?: "Plan complete. Keep running or finish.")
    }

    fun pause(now: Long) {
        tick(now)
        if (run.phase == RunPhase.RUNNING || run.phase == RunPhase.AUTO_PAUSED) {
            run = run.paused(RunPhase.PAUSED); resetSensors(clearAutoPausePrevious = true)
        }
    }
    fun resume(now: Long) {
        tick(now)
        if (run.phase == RunPhase.PAUSED || run.phase == RunPhase.AUTO_PAUSED) {
            run = run.closePause(run.lastEvent).copy(phase = RunPhase.RUNNING, segment = run.segment + 1)
            resetSensors(clearAutoPausePrevious = true)
            lastSampleAt = max(lastSampleAt, now - 1)
        }
    }
    private fun resetSensors(clearAutoPausePrevious: Boolean = false) {
        lastFix = null; pressureBase = null; pace = null
        paceSamples.clear()
        autoPause.reset(clearPrevious = clearAutoPausePrevious)
    }
    fun currentHr(now: Long): Int? = latestHr?.takeIf { now - it.first in 0..5000 }?.second
    fun heartRate(now: Long, bpm: Int) {
        if (bpm !in 20..250) return
        latestHr = now to bpm
        if (run.phase == RunPhase.RUNNING) run = run.copy(lapHrTotal = run.lapHrTotal + bpm, lapHrCount = run.lapHrCount + 1, lapHrMax = max(run.lapHrMax, bpm))
        if (run.phase == RunPhase.RECOVERY) {
            val elapsed = now + epochOffset - (run.stoppedAt ?: return)
            if (elapsed in 59000..62000 && run.recovery60 == null) run = run.copy(recovery60 = bpm)
            if (elapsed in 119000..122000 && run.recovery120 == null) run = run.copy(recovery120 = bpm, phase = RunPhase.FINISHED)
        }
    }
    fun pressure(hPa: Float) {
        if (run.phase != RunPhase.RUNNING || hPa !in 300f..1100f) return
        val alt = 44330.0 * (1.0 - (hPa / 1013.25).pow(0.190295))
        val prior = pressureBase
        if (prior == null || abs(alt - prior) >= 3) {
            pressureBase = alt
            run = run.copy(climb = (run.climb ?: 0.0) + (prior?.let { max(alt - it, 0.0) } ?: 0.0))
        }
    }

    fun position(now: Long, fix: Fix): RunPoint? {
        if (run.phase !in listOf(RunPhase.AUTO_PAUSED, RunPhase.RUNNING)) return null
        if (fix.accuracy !in 0f..35f || now - fix.elapsedMs !in 0..5000 || fix.elapsedMs <= lastSampleAt) return null
        if (fix.lat !in -90.0..90.0 || fix.lon !in -180.0..180.0 || (fix.lat == 0.0 && fix.lon == 0.0)) return null
        val previous = lastFix
        lastSampleAt = fix.elapsedMs
        val dt = previous?.let { (fix.elapsedMs - it.elapsedMs) / 1000.0 }
        val meters = previous?.let { distance(it, fix) } ?: 0.0
        val continuous = dt != null && dt > 0 && dt <= 20 && meters <= 15 * dt + 5
        val speed = fix.speed?.takeIf { it.isFinite() && it in 0.0..15.0 } ?: if (continuous) meters / dt!! else null
        tick(now)
        if (run.phase == RunPhase.AUTO_PAUSED) {
            if (run.autoPause && autoPause.paused(fix) is RunAutoPause.Change.Resume) {
                resume(now)
                say("Resumed.")
                lastFix = fix
                paceSamples.add(PaceSample(fix.elapsedMs, run.meters))
                return point(fix, now)
            }
            lastFix = fix
            return null
        }
        if (run.phase != RunPhase.RUNNING) return null
        if (run.autoPause && autoPause.running(fix) is RunAutoPause.Change.Pause) {
            run = run.paused(RunPhase.AUTO_PAUSED)
            resetSensors(clearAutoPausePrevious = false)
            lastFix = fix
            say("Paused.")
            return null
        }
        if (previous != null && !continuous) {
            run = run.copy(segment = run.segment + 1)
            paceSamples.clear()
        }
        if (continuous) run = run.copy(meters = run.meters + meters)
        paceSamples.add(PaceSample(fix.elapsedMs, run.meters))
        paceSamples.removeAll { fix.elapsedMs - it.elapsedMs > RunPace.CURRENT_WINDOW_MS }
        pace = speed?.takeIf { it >= 0.4 }?.let { val sample = 1000 / it; pace?.let { p -> p * 0.8 + sample * 0.2 } ?: sample }
        lastFix = fix
        splitTracker.update(run.meters, run.movingMs / 1000.0)?.let { say(it.spokenText) }
        checkStep()
        return point(fix, now)
    }

    private fun point(fix: Fix, now: Long) = RunPoint(fix.elapsedMs + epochOffset, run.segment, fix.lat, fix.lon,
        fix.altitude?.takeIf { it.isFinite() }, currentHr(now), run.meters)

    fun finish(now: Long) {
        // A tick normally calls this only from the explicit duration guard.
        if (run.stoppedAt != null) return
        if (now > clock && run.movingMs < 86_400_000) tick(now)
        if (run.stoppedAt != null) return
        val hr = currentHr(now)
        val end = max(run.start + 1, now + epochOffset)
        run = run.closePause(end).endLap("stopped").copy(stoppedAt = end, recovery0 = hr,
            phase = if (hr != null) RunPhase.RECOVERY else RunPhase.FINISHED)
        resetSensors()
    }
    fun finishRecovery() { if (run.phase == RunPhase.RECOVERY) run = run.copy(phase = RunPhase.FINISHED) }
}
