package com.nmarkspdx.tresfort.recorder

import java.util.Locale
import kotlin.math.roundToInt

internal const val RUN_CHECKPOINT_INTERVAL_MS = 5_000L
internal const val RUN_WAKELOCK_TIMEOUT_MS = 10L * 60_000L
internal const val RUN_WAKELOCK_REFRESH_MS = 5L * 60_000L

/**
 * Pure persistence throttle policy for [RunRecordingService]:
 * flushes immediately on GPS points, explicit commands, phase/lap/recovery transitions,
 * or once every [minIntervalMs] while dirty during steady 1-second ticking.
 */
internal fun shouldFlushRunCheckpoint(
    lastSaved: Run?,
    current: Run,
    point: RunPoint?,
    force: Boolean,
    nowElapsedMs: Long,
    lastFlushElapsedMs: Long,
    minIntervalMs: Long = RUN_CHECKPOINT_INTERVAL_MS,
): Boolean {
    if (force || point != null || lastSaved == null) return true
    if (lastSaved.phase != current.phase) return true
    if (lastSaved.laps.size != current.laps.size) return true
    if (lastSaved.recovery0 != current.recovery0 ||
        lastSaved.recovery60 != current.recovery60 ||
        lastSaved.recovery120 != current.recovery120
    ) return true
    if (current == lastSaved) return false
    return (nowElapsedMs - lastFlushElapsedMs) >= minIntervalMs
}

/** True while a partial WakeLock must keep Doze from stalling step countdowns or recovery HR windows. */
internal fun needsRunWakeLock(phase: RunPhase): Boolean =
    phase == RunPhase.RUNNING || phase == RunPhase.AUTO_PAUSED || phase == RunPhase.RECOVERY

internal fun formatRunPacePerKm(movingMs: Long, meters: Double): String? {
    if (movingMs <= 0L || meters < 10.0) return null
    val secPerKm = ((movingMs / 1000.0) / (meters / 1000.0)).roundToInt()
    if (secPerKm <= 0 || secPerKm > 3600) return null
    return String.format(Locale.ROOT, "%d:%02d /km", secPerKm / 60, secPerKm % 60)
}
