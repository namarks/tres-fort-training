package com.nmarkspdx.tresfort.recorder

import androidx.health.connect.client.records.ExerciseSegment
import java.time.Duration
import java.time.Instant
import kotlin.test.*

class RunHealthPauseTest {
    @Test fun fiftyMinuteSessionWithTwentyMinutePauseExportsThirtyActiveMinutes() {
        val start = Instant.parse("2024-11-30T10:00:00Z")
        val end = start.plusSeconds(50 * 60L)
        val e = RunEngine(Run.start("member",start.toEpochMilli(),emptyList(),false,null),0)
        e.pause(10 * 60000L)
        e.resume(30 * 60000L)
        e.finish(50 * 60000L)
        val segments = e.run.healthPauseSegments()
        val pause = segments.single()
        assertEquals(ExerciseSegment.EXERCISE_SEGMENT_TYPE_PAUSE,pause.segmentType)
        assertEquals(start.plusSeconds(10 * 60L),pause.startTime)
        assertEquals(start.plusSeconds(30 * 60L),pause.endTime)
        val active = Duration.between(start,end).minus(Duration.between(pause.startTime,pause.endTime))
        assertEquals(Duration.ofMinutes(30),active)
        assertEquals(e.run.movingMs,active.toMillis())
        assertFailsWith<IllegalArgumentException> { e.run.copy(pauses=null).healthPauseSegments() }
    }
}
