package com.nmarkspdx.tresfort.core

import java.util.Locale
import kotlinx.serialization.json.*
import kotlin.test.*

class WorkoutPresentationTest {
    private fun fixture(name: String) = requireNotNull(javaClass.getResourceAsStream("/$name.json")).bufferedReader().use {
        Json.parseToJsonElement(it.readText()).jsonObject
    }

    @Test fun canonicalSportsUseTheSameOrderedNamesAsTheOtherClients() {
        assertEquals(fixture("Sports").rows("sports").map { it.string("id") to it.string("label") },
            Sports.labels.entries.map { it.key to it.value })
    }

    @Test fun mixedWorkoutShowsServerVolumeRecordsAndActualSessionDuration() {
        val fixture = fixture("WorkoutSummaryPresentation")
        val result = workoutRecap(fixture.obj("summary")!!, fixture.obj("session")!!, fixture.rows("sets"), Locale.US)
        assertEquals(listOf(WorkoutStat("Duration", "45 min"), WorkoutStat("Weight lifted", "990 lb"),
            WorkoutStat("Working sets", "6"), WorkoutStat("Reps", "42")), result.stats)
        assertEquals("45 lb · 12 reps", result.records.single().label)
        assertEquals("Previous: 10 reps", result.records.single().previous)
        assertEquals(2L, result.cohorts.last().setCount)
        assertEquals("Goblet Squat · 2 of 3 sets, 1 changed, 1 missed", result.targetDifferences.single())
    }

    @Test fun timedAndMixedUnitWorkoutsReportOnlyComparableQuantities() {
        val f = fixture("WorkoutSummaryPresentation")
        val base = f.obj("summary")!!
        val cohorts = base.rows("cohorts")
        val mixed = JsonObject(base + ("cohorts" to JsonArray(cohorts + JsonObject(cohorts.first() + ("unit" to JsonPrimitive("kg"))))))
        val session = JsonObject(f.obj("session")!! - "started_at")
        val deleted = JsonObject(f.rows("sets").last() + ("deleted_at" to JsonPrimitive(123)))
        val warmup = JsonObject(f.rows("sets").last() + ("is_warmup" to JsonPrimitive(1)))
        val other = JsonObject(f.rows("sets").last() + ("session_id" to JsonPrimitive("elsewhere")))
        val result = workoutRecap(mixed, session, f.rows("sets") + listOf(warmup, deleted, other), Locale.US)
        assertEquals(listOf(WorkoutStat("Reps", "42"), WorkoutStat("Working sets", "6"), WorkoutStat("Timed work", "1m 15s")), result.stats)
        assertFailsWith<IllegalArgumentException> {
            workoutRecap(base, JsonObject(session + ("attempt" to JsonPrimitive(12))), emptyList())
        }
    }

    @Test fun completionReportPreservesBodyweightAssistanceAndCrossUnitBests() {
        val summary = fixture("WorkoutCompletion")
        val session = buildJsonObject {
            put("id", summary.getValue("session_id")); put("date", summary.getValue("date"))
            put("status", "completed"); put("attempt", summary.getValue("attempt"))
        }
        val result = workoutRecap(summary, session, emptyList(), Locale.US)
        assertEquals("BW−30 lb assist · 12 reps", result.records.single().label)
        assertEquals("Strict BW · 45s", result.cohorts.last().label)
        val row = JsonObject(summary.rows("records").single() + mapOf(
            "weight" to JsonPrimitive(24), "unit" to JsonPrimitive("kg"),
            "previous_weight" to JsonPrimitive(53), "previous_unit" to JsonPrimitive("lb")))
        val cross = workoutRecap(JsonObject(summary + ("records" to JsonArray(listOf(row)))), session, emptyList(), Locale.US)
        assertEquals("Previous: 10 reps at 53 lb", cross.records.single().previous)
    }
}
