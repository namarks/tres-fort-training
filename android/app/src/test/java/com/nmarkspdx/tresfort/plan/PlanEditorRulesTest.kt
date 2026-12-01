package com.nmarkspdx.tresfort.plan

import java.time.LocalDate
import kotlin.test.*
import kotlinx.serialization.json.*

class PlanEditorRulesTest {
    @Test fun scheduleTimesUpdatePreservesSiblingDaysAndClearsCleanly() {
        val initial = Json.parseToJsonElement("""{
            "week": {"mon": "w1", "wed": "w2"},
            "extras": {"mon": ["w3"]},
            "times": {"mon": {"w1": "07:30"}, "wed": {"w2": "18:00"}, "fri": {"stale-id": "09:00"}}
        }""").jsonObject

        val added = withScheduleTime(initial, "mon", "w3", "19:15")
        assertEquals("07:30", (added["mon"] as JsonObject).txt("w1"))
        assertEquals("19:15", (added["mon"] as JsonObject).txt("w3"))
        assertEquals("18:00", (added["wed"] as JsonObject).txt("w2"))
        assertNull(added["fri"])

        val clearedMon = withScheduleTime(
            buildJsonObject { put("times", added) },
            "mon",
            "w1",
            null,
        )
        assertNull((clearedMon["mon"] as JsonObject)["w1"])
        assertEquals("19:15", (clearedMon["mon"] as JsonObject).txt("w3"))

        val clearedAll = withScheduleTime(
            Json.parseToJsonElement("""{"times":{"mon":{"w1":"07:30"}}}""").jsonObject,
            "mon",
            "w1",
            null,
        )
        assertTrue(clearedAll.isEmpty())
    }

    @Test fun programAndRaceParseAndComputeCurrentWeek() {
        val meta = Json.parseToJsonElement("""{
            "race": {
                "name": "Portland Half",
                "date": "2026-10-18",
                "discipline": "running",
                "distance": "Half Marathon",
                "distance_m": 21097.5,
                "goal_time_s": 5700,
                "priority": "A"
            },
            "program": {
                "name": "Half Build",
                "start": "2026-09-07",
                "repeat": false,
                "workout_ids": ["w1"],
                "weeks": [
                    {"label": "Base 1", "week": {"mon": "w1", "wed": "w2"}, "targets": {"slot-1": {"target_sets": 4}}},
                    {"label": "Build 1", "week": {"mon": "w1", "fri": "w2"}}
                ]
            }
        }""").jsonObject

        val race = requireNotNull(parseRaceGoal(meta))
        assertEquals("Portland Half", race.name)
        assertEquals(5700, race.goalTimeS)
        assertEquals("1:35:00", formatGoalDuration(5700))
        assertEquals(5700, parseGoalTimeSeconds("1:35:00"))
        assertEquals(2550, parseGoalTimeSeconds("42:30"))
        assertNull(parseGoalTimeSeconds("1:99:00"))

        val program = requireNotNull(parseProgram(meta))
        assertEquals("Half Build", program.name)
        assertEquals(2, program.weeks.size)
        assertEquals(1, program.weeks[0].targetOverrideCount)
        assertNull(currentProgramWeekIndex(program, LocalDate.of(2026, 9, 6)))
        assertEquals(0, currentProgramWeekIndex(program, LocalDate.of(2026, 9, 7)))
        assertEquals(1, currentProgramWeekIndex(program, LocalDate.of(2026, 9, 14)))
        assertNull(currentProgramWeekIndex(program, LocalDate.of(2026, 9, 21)))
        assertEquals(0, currentProgramWeekIndex(program.copy(repeat = true), LocalDate.of(2026, 9, 21)))

        val preserved = buildRacePayload(
            name = race.name,
            date = race.date,
            discipline = "running",
            distanceMeters = race.distanceM,
            goalTimeSeconds = race.goalTimeS,
            existing = race,
        )
        assertEquals(5700, (preserved["goal_time_s"] as JsonPrimitive).int)
        assertEquals("A", preserved.txt("priority"))
        assertEquals("Half Marathon", preserved.txt("distance"))

        val clearedGoal = buildRacePayload(
            name = race.name,
            date = race.date,
            discipline = "running",
            distanceMeters = 10_000.0,
            goalTimeSeconds = null,
            existing = race,
        )
        assertNull(clearedGoal["goal_time_s"])
        assertNull(clearedGoal["distance"])
        assertEquals("A", clearedGoal.txt("priority"))

        val previewReq = buildJsonObject {
            putJsonObject("open") { put("weeks", 8) }
            put("today", "2026-11-30")
            put("long_run_weekday", "sun")
            put("unit", "km")
        }
        val previewRes = Json.parseToJsonElement("""{
            "start": "2026-12-07",
            "plan_version": 12,
            "rules": {
                "long_run_now_m": 10000,
                "longest_recent_m": 10000,
                "peak_m": 18000,
                "easy_every": 4,
                "taper_weeks": 1,
                "shorten_other_runs": true,
                "unit": "km",
                "workout_weekday": null,
                "style": "finish"
            }
        }""").jsonObject
        val saveReq = resolveBuildSaveRequest(previewReq, previewRes, fallbackVersion = 10)
        assertEquals("2026-12-07", saveReq.txt("start"))
        assertEquals(10000, (saveReq["long_run_now_m"] as JsonPrimitive).int)
        assertEquals(18000, (saveReq["peak_m"] as JsonPrimitive).int)
        assertEquals(JsonNull, saveReq["workout_weekday"])
        assertEquals(JsonPrimitive(true), saveReq["save"])
        assertEquals(12, (saveReq["expected_version"] as JsonPrimitive).int)
        assertNull(saveReq["longest_recent_m"])
        assertNull(saveReq["style"])
    }

    @Test fun blockPartitionAndReorderingJumpOverSupersetsWithoutSplitting() {
        fun slot(id: String, order: Int, group: String? = null) = buildJsonObject {
            put("id", id)
            put("order_index", order)
            put("target_sets", 3)
            if (group != null) {
                put("group_id", group)
                put("group_rest_seconds", 90)
                put("group_transition_seconds", 15)
            }
        }
        val slots = listOf(
            slot("a", 0),
            slot("b", 1, "11111111-1111-1111-1111-111111111111"),
            slot("c", 2, "11111111-1111-1111-1111-111111111111"),
            slot("d", 3),
        )
        val blocks = partitionExerciseBlocks(slots)
        assertEquals(3, blocks.size)
        assertTrue(blocks[0] is ExerciseDisplayBlock.Standalone)
        assertTrue(blocks[1] is ExerciseDisplayBlock.Grouped)
        assertTrue(blocks[2] is ExerciseDisplayBlock.Standalone)
        assertEquals("Superset", (blocks[1] as ExerciseDisplayBlock.Grouped).kindLabel)

        // Moving standalone A down past (B, C) lands at target index 2 in others [B, C, D] -> [B, C, A, D]
        assertNull(moveBlockTargetOrder(blocks, 0, -1))
        assertEquals(2, moveBlockTargetOrder(blocks, 0, +1))
        // Moving (B, C) up past A lands at 0 in others [A, D] -> [B, C, A, D]
        assertEquals(0, moveBlockTargetOrder(blocks, 1, -1))
        // Moving (B, C) down past D lands at 2 in others [A, D] -> [A, D, B, C]
        assertEquals(2, moveBlockTargetOrder(blocks, 1, +1))
        // Moving standalone D up past (B, C) lands at 1 in others [A, B, C] -> [A, D, B, C]
        assertEquals(1, moveBlockTargetOrder(blocks, 2, -1))
        assertNull(moveBlockTargetOrder(blocks, 2, +1))

        // Creating a new group from non-adjacent standalone slots A and D places them at index 0
        // in others [B, C] -> [A, D, B, C] without splitting (B, C)
        assertEquals(0, newGroupTargetOrder(slots, listOf("a", "d")))
    }
}
