package com.nmarkspdx.tresfort.recorder

import kotlin.math.abs
import kotlin.test.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

class RunAutoPauseAndSplitsTest {
    private val start = 1_730_000_000_000L
    private fun fix(t: Long, lat: Double, speed: Double?) = Fix(t, lat, -122.0, 30.0, 3f, speed)

    @Test fun motionAccumulatorComputesOneSecondRmsInG() {
        val acc = RunMotionAccumulator()
        val g = 9.80665
        var emitted: RunMotionSample? = null
        // 25 samples over 1.0s at constant 1g along X -> RMS should be ~1.0g.
        for (i in 0..25) {
            emitted = acc.add(g, 0.0, 0.0, i * 40_000_000L, 1_000L + i * 40L)
            if (i < 25) assertNull(emitted)
        }
        val sample = assertNotNull(emitted)
        assertEquals(2_000L, sample.elapsedMs)
        assertTrue(abs(sample.level - 1.0) < 0.001)
    }

    @Test fun quietPhoneRightAfterRunningPausesBeforeLaggingGpsSpeedFallsAndHoldsPause() {
        val e = RunEngine(Run.start("owner", start, emptyList(), auto = true, strap = null), 0)
        // Running motion + movement for 3 seconds.
        for (s in 0..2) {
            val t = s * 1_000L
            e.motion(RunMotionSample(t, 1.6))
            e.position(t, fix(t, 37.0 + s * 0.00003, 3.3))
        }
        assertEquals(RunPhase.RUNNING, e.run.phase)

        // Runner stops at a light and handles the phone (0.16g = quiet <= 0.17g,
        // which would otherwise read as steps >= 0.15g). GPS speed still lags at 2.8 m/s
        // while position stays put.
        val stopLat = 37.0 + 2 * 0.00003
        for (s in 3..5) {
            val t = s * 1_000L
            e.motion(RunMotionSample(t, 0.16))
            e.position(t, fix(t, stopLat, 2.8))
        }
        assertEquals(RunPhase.AUTO_PAUSED, e.run.phase)

        // Next second: still quiet (0.16g) with lagging GPS speed (2.5 m/s) -> must NOT resume!
        e.motion(RunMotionSample(6_000L, 0.16))
        assertNull(e.position(6_000L, fix(6_000L, stopLat, 2.5)))
        assertEquals(RunPhase.AUTO_PAUSED, e.run.phase)

        // Runner actually starts stepping again (0.35g) and moving (> 1.4 m/s) -> resumes on single fix!
        e.motion(RunMotionSample(7_000L, 0.35))
        e.motion(RunMotionSample(8_000L, 0.45))
        assertNotNull(e.position(8_000L, fix(8_000L, stopLat + 0.00002, 2.2)))
        assertEquals(RunPhase.RUNNING, e.run.phase)
    }

    @Test fun walkingRightAfterRunningDoesNotPause() {
        val e = RunEngine(Run.start("owner", start, emptyList(), auto = true, strap = null), 0)
        for (s in 0..2) {
            val t = s * 1_000L
            e.motion(RunMotionSample(t, 1.5))
            e.position(t, fix(t, 37.0 + s * 0.00003, 3.0))
        }
        // Walking recovery: motion >= 0.18g, GPS speed dips to 0.6 m/s.
        val baseLat = 37.0 + 2 * 0.00003
        for (s in 3..8) {
            val t = s * 1_000L
            e.motion(RunMotionSample(t, 0.22))
            e.position(t, fix(t, baseLat + (s - 2) * 0.000006, 0.6))
        }
        assertEquals(RunPhase.RUNNING, e.run.phase)
    }

    @Test fun quietPhoneRightAfterRunningDoesNotPauseWhileFixesCoverGround() {
        val e = RunEngine(Run.start("owner", start, emptyList(), auto = true, strap = null), 0)
        for (s in 0..2) {
            val t = s * 1_000L
            e.motion(RunMotionSample(t, 1.4))
            e.position(t, fix(t, 37.0 + s * 0.00003, 3.2))
        }
        // Motion is quiet, but positions keep advancing ~3.3 m/s -> GPS position vetoes pause.
        for (s in 3..6) {
            val t = s * 1_000L
            e.motion(RunMotionSample(t, 0.10))
            e.position(t, fix(t, 37.0 + s * 0.00003, 3.2))
        }
        assertEquals(RunPhase.RUNNING, e.run.phase)
    }

    @Test fun stillPhonePausesSoonerAndRejectsGpsJumpWhilePaused() {
        val detector = RunAutoPause()
        detector.addMotion(RunMotionSample(0L, 0.05))
        detector.addMotion(RunMotionSample(1_000L, 0.05))
        assertNull(detector.running(fix(0L, 37.0, 0.5)))
        // Only 2 fixes / 1s span needed when still, even at 0.5 m/s (< 0.8 m/s).
        assertEquals(RunAutoPause.Change.Pause(1_000L), detector.running(fix(1_000L, 37.0, 0.5)))
        detector.reset()

        // While paused and still, even a fast speed reading must not resume.
        detector.addMotion(RunMotionSample(2_000L, 0.05))
        assertNull(detector.paused(fix(2_000L, 37.0, 3.0)))
        // Without speed, a 25 m/s GPS jump must not resume either.
        detector.addMotion(RunMotionSample(5_000L, 0.12))
        detector.addMotion(RunMotionSample(6_000L, 0.12))
        assertNull(detector.paused(fix(6_000L, 37.001, null)))
    }

    @Test fun gpsOnlyAutoPauseWorksOnTwoSecondFixCadence() {
        val e = RunEngine(Run.start("owner", start, emptyList(), auto = true, strap = null), 0)
        // Stationary fixes arriving every 2 seconds with no motion samples must still pause.
        e.position(0L, fix(0L, 37.0, 0.0))
        e.position(2_000L, fix(2_000L, 37.0, 0.0))
        assertEquals(RunPhase.RUNNING, e.run.phase)
        e.position(4_000L, fix(4_000L, 37.0, 0.0))
        assertEquals(RunPhase.AUTO_PAUSED, e.run.phase)

        // Resumes on 2-second cadence once moving > 1.4 m/s across 2 seconds.
        assertNull(e.position(8_000L, fix(8_000L, 37.00004, 2.2)))
        assertNotNull(e.position(10_000L, fix(10_000L, 37.00008, 2.2)))
        assertEquals(RunPhase.RUNNING, e.run.phase)

        // A > 6s gap between stationary fixes does not count stale history toward a pause.
        val sparse = RunAutoPause()
        assertNull(sparse.running(fix(0L, 37.0, 0.0)))
        assertNull(sparse.running(fix(7_000L, 37.0, 0.0)))
        assertNull(sparse.running(fix(14_000L, 37.0, 0.0)))
    }

    @Test fun stillPhoneAutoPauseWorksOnThreeSecondFixCadence() {
        val detector = RunAutoPause()
        detector.addMotion(RunMotionSample(2_000L, 0.05))
        detector.addMotion(RunMotionSample(3_000L, 0.05))
        assertNull(detector.running(fix(0L, 37.0, 0.5)))
        assertEquals(RunAutoPause.Change.Pause(3_000L), detector.running(fix(3_000L, 37.0, 0.5)))
    }

    @Test fun splitAnnouncementsMatchIosWordingAndUnits() {
        val mileSplit = RunSplit(number = 3, unit = RunDistanceUnit.MILES, seconds = 512.0, averagePace = 521.0)
        assertEquals("Mile 3 in 8 32. Average 8 41 a mile.", mileSplit.spokenText)

        val kmSplit = RunSplit(number = 1, unit = RunDistanceUnit.KILOMETERS, seconds = 305.0, averagePace = 300.0)
        assertEquals("Kilometer 1 in 5 oh 5. Average 5 minutes a kilometer.", kmSplit.spokenText)

        val slowSplit = RunSplit(number = 2, unit = RunDistanceUnit.MILES, seconds = 3_665.0, averagePace = 3_600.0)
        assertEquals("Mile 2 in 1 hour 1 minute 5 seconds. Average 1 hour a mile.", slowSplit.spokenText)
    }

    @Test fun splitTrackerTracksUnitsSkipsRecoveredSplitsAndRespectsMute() {
        val recovered = RunSplitTracker(RunDistanceUnit.MILES, initialMeters = 2_000.0, initialMovingSeconds = 600.0)
        assertEquals(1, recovered.completed)
        assertNull(recovered.update(meters = 3_200.0, movingSeconds = 960.0))
        val second = assertNotNull(recovered.update(meters = 3_220.0, movingSeconds = 970.0))
        assertEquals(2, second.number)

        val spoken = mutableListOf<String>()
        val muted = RunEngine(
            Run.start("owner", start, emptyList(), auto = false, strap = null, unit = RunDistanceUnit.KILOMETERS, speakSplits = false),
            0,
        ).apply { announcement = { spoken.add(it) } }
        // Advance > 1 km across smooth 1s fixes (~3.33 m/s -> 0.00003 deg lat/s).
        for (s in 0..320) {
            val t = s * 1_000L
            muted.position(t, fix(t, 37.0 + s * 0.00003, 3.33))
        }
        assertTrue(muted.run.meters > 1_000.0)
        assertTrue(spoken.isEmpty())
    }

    @Test fun freshCurrentPaceUsesThirtySecondWindowAndExpiresWhenGpsStops() {
        val e = RunEngine(
            Run.start("owner", start, emptyList(), auto = false, strap = null, unit = RunDistanceUnit.MILES),
            0,
        )
        // Before 10s of fixes, current pace is null.
        for (s in 0..5) {
            val t = s * 1_000L
            e.position(t, fix(t, 37.0 + s * 0.00003, 3.33))
        }
        assertNull(e.currentPaceSecondsPerUnit(5_000L))

        // At 15s of steady ~3.33 m/s (~300 s/km -> ~482 s/mi), pace is populated and fresh.
        for (s in 6..15) {
            val t = s * 1_000L
            e.position(t, fix(t, 37.0 + s * 0.00003, 3.33))
        }
        val paceMi = assertNotNull(e.currentPaceSecondsPerUnit(15_000L))
        assertTrue(paceMi in 450.0..520.0, "Expected ~483 s/mi, got $paceMi")

        // After > 10s with no new GPS fix, fresh pace expires to null.
        assertNull(e.currentPaceSecondsPerUnit(26_000L))

        // While paused, current pace is null.
        e.pause(16_000L)
        assertNull(e.currentPaceSecondsPerUnit(16_000L))
    }

    @Test fun notificationPriorityLeadsWithPaceForFreestyleAndTimeLeftForPlannedSteps() {
        val freestyle = Run.start("owner", start, emptyList(), auto = true, strap = null, unit = RunDistanceUnit.MILES)
            .copy(movingMs = 600_000L, meters = 2_000.0)
        val liveFree = formatRunNotification(freestyle, currentPaceSecPerUnit = 492.0, heartRate = 152)
        assertTrue(liveFree.leadsWithPace)
        assertEquals("8:12 /mi · Pace", liveFree.title)
        assertEquals("10:00 · 1.24 mi · 152 bpm", liveFree.text)

        val pausedFree = freestyle.paused(RunPhase.AUTO_PAUSED)
        val pausedNotice = formatRunNotification(pausedFree, currentPaceSecPerUnit = 492.0, heartRate = null)
        assertFalse(pausedNotice.leadsWithPace)
        assertEquals("Auto-paused · 10:00", pausedNotice.title)

        val planned = Run.start(
            "owner", start,
            steps = listOf(Step("work", duration = 120, distance = null, target = buildJsonObject { put("type", "heart_rate"); put("min_bpm", 150); put("max_bpm", 160) }, round = 2, rounds = 4)),
            auto = true, strap = "AA:BB", unit = RunDistanceUnit.MILES,
        ).copy(movingMs = 30_000L, meters = 150.0)
        val plannedNotice = formatRunNotification(planned, currentPaceSecPerUnit = 480.0, heartRate = 156)
        assertFalse(plannedNotice.leadsWithPace)
        assertEquals("Run · Rep 2 of 4 · 1:30 left", plannedNotice.title)
        assertTrue(plannedNotice.text.startsWith("156 bpm"))

        // Running on after all planned steps complete -> leads with pace again.
        val afterPlan = planned.endLap("completed")
        val afterPlanNotice = formatRunNotification(afterPlan, currentPaceSecPerUnit = 500.0, heartRate = null)
        assertTrue(afterPlanNotice.leadsWithPace)
        assertEquals("8:20 /mi · Pace", afterPlanNotice.title)
    }

    @Test fun legacyRunCheckpointsDeserializeWithoutUnitOrSpeakSplits() {
        val original = Run.start("owner", start, emptyList(), auto = true, strap = null)
        val stripped = JsonObject(Json.encodeToJsonElement(original).jsonObject - "unit" - "speakSplits")
        val decoded = Json.decodeFromJsonElement<Run>(stripped)
        assertEquals(RunDistanceUnit.KILOMETERS, decoded.unit)
        assertTrue(decoded.speakSplits)
    }
}
