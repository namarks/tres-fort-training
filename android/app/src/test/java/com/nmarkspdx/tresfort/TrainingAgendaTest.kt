package com.nmarkspdx.tresfort

import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.LocalDate
import java.util.Locale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class TrainingAgendaTest {
    @Test fun manualActivityAloneMarksAPastDateAndAppearsInItsAgenda() {
        val yesterday = LocalDate.parse("2026-11-29")
        val today = yesterday.plusDays(1)
        val state = Json.parseToJsonElement("""{
            "server_time": 11, "plan_version": 0, "plan": null,
            "sessions": [], "sets": [], "external_events": [], "external_activities": [],
            "activities": [{"id":"match","user_id":"member","date":"2026-11-29","updated_at":10,
                            "type":"soccer","title":"Evening match"}]
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val projection = snapshot.calendar(yesterday, yesterday, today).singleOrNull()
        assertNull(projection)
        val agenda = TrainingAgenda(snapshot, today, Locale.US)
        assertTrue(agenda.hasTraining(yesterday, projection))
        assertEquals("Logged activity", agenda.dateLabel(yesterday, projection))
        assertEquals(listOf("Evening match"), agenda.entries(yesterday, projection).map { it.title })
        assertFalse(agenda.hasTraining(yesterday.minusDays(1), null))
        assertTrue(agenda.entries(yesterday.minusDays(1), null).isEmpty())
    }

    @Test fun zeroExerciseActivityRoutesToLogOrRecordNeverLifting() {
        val today = LocalDate.parse("2026-11-30") // Monday
        val state = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "schedule": {
                    "week": { "mon": "soccer" },
                    "extras": { "mon": ["easy_run", "lift"] },
                    "times": { "mon": { "easy_run": "07:00", "lift": "18:00", "soccer": "20:00" } }
                },
                "workouts": [
                    { "id": "soccer", "name": "Soccer", "exercises": [] },
                    { "id": "easy_run", "name": "Easy run", "exercises": [] },
                    { "id": "lift", "name": "Lower body A", "exercises": [
                        { "id": "s1", "exercise_id": "squat", "exercise_name": "Goblet squat", "target_sets": 3, "target_reps": 8 }
                    ] }
                ]
            },
            "sessions": [], "sets": [], "external_events": [], "external_activities": [], "activities": []
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val model = TrainingAgenda(snapshot, today, Locale.US).buildToday()

        // Ordered by explicit schedule.times: 07:00 Easy run, 18:00 Lower body A, 20:00 Soccer
        assertEquals(listOf("Easy run", "Lower body A", "Soccer"), model.rows.map { it.title })
        assertEquals(listOf(TodayRowAction.RECORD, TodayRowAction.START, TodayRowAction.LOG), model.rows.map { it.action })
        assertEquals(listOf(WorkoutKind.ACTIVITY, WorkoutKind.LIFT, WorkoutKind.ACTIVITY), model.rows.map { it.kind })
        assertEquals(listOf(420, 1080, 1200), model.rows.map { it.scheduledMinutes })
        assertEquals(model.rows.first().id, model.nextId)
    }

    @Test fun completedExternalRunAndMatchedActivityFoldIntoPlannedRowsWithoutDuplicates() {
        val today = LocalDate.parse("2026-11-30") // Monday
        val state = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "schedule": {
                    "week": { "mon": "run_plan" },
                    "extras": { "mon": ["soccer", "lift"] }
                },
                "workouts": [
                    { "id": "run_plan", "name": "Tempo run", "exercises": [
                        { "id": "r1", "exercise_id": "ex_outdoor_run", "exercise_name": "Outdoor run", "target_sets": 1, "target_reps": 1 }
                    ] },
                    { "id": "soccer", "name": "Soccer", "exercises": [] },
                    { "id": "lift", "name": "Kettlebell A", "exercises": [
                        { "id": "s1", "exercise_id": "swing", "exercise_name": "Kettlebell swing", "target_sets": 4, "target_reps": 12 }
                    ] }
                ]
            },
            "sessions": [], "sets": [], "external_events": [],
            "external_activities": [
                { "id": "ext-run", "user_id": "member", "date": "2026-11-30", "kind": "run", "sport": "run",
                  "source": "garmin", "source_attribution": "Garmin Forerunner 945", "name": "Morning Run",
                  "distance_m": 8000, "moving_time_sec": 2400, "canonical": 1, "synced_at": 90 },
                { "id": "ext-ride", "user_id": "member", "date": "2026-11-30", "kind": "ride", "sport": "ride",
                  "source": "intervals", "name": "Commute", "distance_m": 12000, "moving_time_sec": 1800,
                  "canonical": 1, "synced_at": 95 }
            ],
            "activities": [
                { "id": "man-soccer", "user_id": "member", "date": "2026-11-30", "type": "soccer",
                  "title": "Pickup match", "duration_minutes": 60, "updated_at": 92 }
            ]
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val model = TrainingAgenda(snapshot, today, Locale.US).buildToday()

        val runRow = model.rows.first { it.title == "Tempo run" }
        assertTrue(runRow.isDone)
        assertEquals(TodayRowAction.NONE, runRow.action)
        assertEquals("Garmin Forerunner 945", runRow.attribution)
        assertEquals("ext-run", runRow.activityId)

        val soccerRow = model.rows.first { it.title == "Soccer" }
        assertTrue(soccerRow.isDone)
        assertEquals("logged", soccerRow.status)
        assertEquals(TodayRowAction.NONE, soccerRow.action)

        // Kettlebell A is the only remaining open item -> leads as Up next
        val liftRow = model.rows.first { it.title == "Kettlebell A" }
        assertEquals(liftRow.id, model.nextId)
        assertEquals(TodayRowAction.START, liftRow.action)

        // Only the unclaimed off-plan ride remains in doneActivities
        assertEquals(listOf("Commute"), model.doneActivities.map { it.title })
    }

    @Test fun weekFortAndUpcomingReflectTrainedPlannedAndRestDays() {
        val today = LocalDate.parse("2026-12-02") // Wednesday
        val state = Json.parseToJsonElement("""{
            "server_time": 200, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "schedule": {
                    "week": { "mon": "lift", "wed": "lift", "fri": "lift" }
                },
                "workouts": [
                    { "id": "lift", "name": "Foundation strength", "exercises": [
                        { "id": "s1", "exercise_id": "squat", "exercise_name": "Goblet squat", "target_sets": 3, "target_reps": 8 }
                    ] }
                ]
            },
            "sessions": [
                { "id": "mon-s", "user_id": "member", "date": "2026-11-30", "slot": 0, "status": "completed", "workout_id": "lift", "updated_at": 100 }
            ],
            "sets": [], "external_events": [], "external_activities": [], "activities": []
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val model = TrainingAgenda(snapshot, today, Locale.US).buildToday()

        assertEquals(7, model.weekDays.size)
        assertEquals(WeekFortState.TRAINED, model.weekDays[0].state) // Mon
        assertEquals(WeekFortState.REST, model.weekDays[1].state)    // Tue
        assertEquals(WeekFortState.PLANNED, model.weekDays[2].state) // Wed (today)
        assertTrue(model.weekDays[2].isToday)
        assertEquals(WeekFortState.REST, model.weekDays[3].state)    // Thu
        assertEquals(WeekFortState.PLANNED, model.weekDays[4].state) // Fri
        assertEquals("1 of 3 done", model.weekSummary)
        assertEquals(LocalDate.parse("2026-12-04"), model.upcoming.first().date)
    }

    @Test fun pendingOfflineLiftMarksTodayRowInProgress() {
        val today = LocalDate.parse("2026-11-30") // Monday
        val state = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "schedule": { "week": { "mon": "lift" } },
                "workouts": [
                    { "id": "lift", "name": "Foundation strength", "exercises": [
                        { "id": "s1", "exercise_id": "squat", "exercise_name": "Goblet squat", "target_sets": 3, "target_reps": 8 }
                    ] }
                ]
            },
            "sessions": [], "sets": [], "external_events": [], "external_activities": [], "activities": []
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val model = TrainingAgenda(snapshot, today, Locale.US).buildToday(pendingTodaySlots = setOf(0))

        val row = model.rows.single()
        assertEquals("in_progress", row.status)
        assertEquals(TodayRowAction.CONTINUE, row.action)
        assertEquals(row.id, model.nextId)
    }

    @Test fun skippedFutureSessionsAreExcludedFromUpcomingAndPlannedRunSetsRunSportKey() {
        val today = LocalDate.parse("2026-11-30") // Monday
        val state = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "meta": {
                    "schedule": { "times": { "mon": { "run_plan": "06:30" } } }
                },
                "schedule": { "week": { "mon": "run_plan", "tue": "lift", "wed": "lift" } },
                "workouts": [
                    { "id": "run_plan", "name": "Tempo run", "exercises": [
                        { "id": "r1", "exercise_id": "ex_outdoor_run", "exercise_name": "Outdoor run", "target_sets": 1, "target_reps": 1 }
                    ] },
                    { "id": "lift", "name": "Foundation strength", "exercises": [
                        { "id": "s1", "exercise_id": "squat", "exercise_name": "Goblet squat", "target_sets": 3, "target_reps": 8 }
                    ] }
                ]
            },
            "sessions": [
                { "id": "skip-tue", "user_id": "member", "date": "2026-12-01", "slot": 0,
                  "status": "skipped", "workout_id": "lift", "updated_at": 100 }
            ],
            "sets": [], "external_events": [], "external_activities": [], "activities": []
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val model = TrainingAgenda(snapshot, today, Locale.US).buildToday()

        val runRow = model.rows.single()
        assertEquals(WorkoutKind.RUN, runRow.kind)
        assertEquals("run", runRow.sportKey)
        assertEquals(390, runRow.scheduledMinutes)
        // Tuesday was skipped even though workout_id is still on the row -> Wednesday leads Coming up.
        assertEquals(LocalDate.parse("2026-12-02"), model.upcoming.first().date)
    }

    @Test fun namedRunsMatchBeforeFallbackRegardlessOfExternalActivityOrder() {
        val today = LocalDate.parse("2026-11-30") // Monday
        val state = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "schedule": {
                    "week": { "mon": "tempo" },
                    "extras": { "mon": ["easy"] }
                },
                "workouts": [
                    { "id": "tempo", "name": "Tempo run", "exercises": [
                        { "id": "r1", "exercise_id": "ex_outdoor_run", "exercise_name": "Outdoor run", "target_sets": 1, "target_reps": 1 }
                    ] },
                    { "id": "easy", "name": "Easy run", "exercises": [
                        { "id": "r2", "exercise_id": "ex_outdoor_run", "exercise_name": "Outdoor run", "target_sets": 1, "target_reps": 1 }
                    ] }
                ]
            },
            "sessions": [], "sets": [], "external_events": [], "activities": [],
            "external_activities": [
                { "id": "ext-easy", "user_id": "member", "date": "2026-11-30", "kind": "run", "sport": "run",
                  "source": "garmin", "source_attribution": "Garmin Forerunner 255", "name": "Easy run",
                  "distance_m": 5000, "moving_time_sec": 1800, "canonical": 1, "synced_at": 80 },
                { "id": "ext-tempo", "user_id": "member", "date": "2026-11-30", "kind": "run", "sport": "run",
                  "source": "garmin", "source_attribution": "Garmin Forerunner 965", "name": "Tempo run",
                  "distance_m": 10000, "moving_time_sec": 2700, "canonical": 1, "synced_at": 90 }
            ]
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val model = TrainingAgenda(snapshot, today, Locale.US).buildToday()

        val tempo = model.rows.first { it.title == "Tempo run" }
        val easy = model.rows.first { it.title == "Easy run" }
        assertEquals("ext-tempo", tempo.activityId)
        assertEquals("Garmin Forerunner 965", tempo.attribution)
        assertTrue(tempo.label.contains("10.0 km"))
        assertEquals("ext-easy", easy.activityId)
        assertEquals("Garmin Forerunner 255", easy.attribution)
        assertTrue(easy.label.contains("5.0 km"))
        assertTrue(model.doneActivities.isEmpty())

        // Named match on the second row still claims before the first row falls back to a generic run name.
        val mixedState = Json.parseToJsonElement(
            state.toString().replace(
                "\"source_attribution\":\"Garmin Forerunner 965\",\"name\":\"Tempo run\"",
                "\"source_attribution\":\"Garmin Forerunner 965\",\"name\":\"Morning Run\"",
            )
        ).jsonObject
        val mixed = TrainingAgenda(TrainingSnapshot.merge("member", null, mixedState), today, Locale.US).buildToday()
        assertEquals("ext-tempo", mixed.rows.first { it.title == "Tempo run" }.activityId)
        assertEquals("ext-easy", mixed.rows.first { it.title == "Easy run" }.activityId)
    }

    @Test fun unrepresentedPendingCheckpointsKeepsUnmatchedTodayCheckpointsRecoverable() {
        val today = LocalDate.parse("2026-11-30")
        val yesterday = today.minusDays(1)
        val pending = listOf(today to 0, today to 1, yesterday to 0)

        // When today became a rest day remotely, both of today's pending checkpoints remain accessible.
        val restState = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": { "id": "p", "user_id": "member", "version": 1, "schedule": { "week": {} }, "workouts": [] },
            "sessions": [], "sets": [], "external_events": [], "external_activities": [], "activities": []
        }""").jsonObject
        val restModel = TrainingAgenda(TrainingSnapshot.merge("member", null, restState), today, Locale.US)
            .buildToday(pendingTodaySlots = setOf(0, 1))
        assertEquals(pending, unrepresentedPendingCheckpoints(pending, today, restModel.rows))

        // When today has an actionable lift on slot 0, slot 0 is represented while slot 1 and yesterday stay in fallback.
        val liftState = Json.parseToJsonElement("""{
            "server_time": 100, "plan_version": 1,
            "plan": {
                "id": "p", "user_id": "member", "version": 1,
                "schedule": { "week": { "mon": "lift" } },
                "workouts": [
                    { "id": "lift", "name": "Foundation strength", "exercises": [
                        { "id": "s1", "exercise_id": "squat", "exercise_name": "Goblet squat", "target_sets": 3, "target_reps": 8 }
                    ] }
                ]
            },
            "sessions": [], "sets": [], "external_events": [], "external_activities": [], "activities": []
        }""").jsonObject
        val liftModel = TrainingAgenda(TrainingSnapshot.merge("member", null, liftState), today, Locale.US)
            .buildToday(pendingTodaySlots = setOf(0, 1))
        assertEquals(listOf(today to 1, yesterday to 0), unrepresentedPendingCheckpoints(pending, today, liftModel.rows))
    }
}
