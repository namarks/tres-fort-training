package com.nmarkspdx.tresfort.recorder

import kotlin.test.*
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class RunCheckpointPolicyTest {
    private val base = Run.start("member", 1_000L, emptyList(), auto = true, strap = null)

    @Test fun steadyTicksThrottleSqlWritesUntilIntervalElapses() {
        val tick1 = base.copy(movingMs = 1_000L, lastEvent = 2_000L)
        assertTrue(shouldFlushRunCheckpoint(null, tick1, null, false, 1_000L, 0L))
        assertFalse(shouldFlushRunCheckpoint(tick1, tick1.copy(movingMs = 2_000L), null, false, 2_000L, 1_000L))
        assertFalse(shouldFlushRunCheckpoint(tick1, tick1.copy(movingMs = 5_000L), null, false, 5_999L, 1_000L))
        assertTrue(shouldFlushRunCheckpoint(tick1, tick1.copy(movingMs = 6_000L), null, false, 6_000L, 1_000L))
        assertFalse(shouldFlushRunCheckpoint(tick1, tick1, null, false, 10_000L, 1_000L))
    }

    @Test fun gpsPointsPhaseLapsAndRecoveryHrFlushImmediately() {
        val point = RunPoint(2_000L, 0, 45.5, -122.6, 20.0, 150, 10.0)
        assertTrue(shouldFlushRunCheckpoint(base, base, point, false, 1_500L, 1_000L))
        assertTrue(shouldFlushRunCheckpoint(base, base.copy(phase = RunPhase.PAUSED), null, false, 1_500L, 1_000L))
        assertTrue(shouldFlushRunCheckpoint(base, base.copy(laps = listOf(buildJsonObject { put("step", 1) })), null, false, 1_500L, 1_000L))
        assertTrue(shouldFlushRunCheckpoint(base, base.copy(recovery60 = 132), null, false, 1_500L, 1_000L))
        assertTrue(shouldFlushRunCheckpoint(base, base, null, force = true, 1_500L, 1_000L))
    }

    @Test fun wakeLockHeldOnlyDuringActiveRunningAutoPauseAndRecovery() {
        assertTrue(needsRunWakeLock(RunPhase.RUNNING))
        assertTrue(needsRunWakeLock(RunPhase.AUTO_PAUSED))
        assertTrue(needsRunWakeLock(RunPhase.RECOVERY))
        assertFalse(needsRunWakeLock(RunPhase.PAUSED))
        assertFalse(needsRunWakeLock(RunPhase.FINISHED))
        assertEquals("5:00 /km", formatRunPacePerKm(300_000L, 1000.0))
        assertNull(formatRunPacePerKm(10_000L, 5.0))
    }
}
