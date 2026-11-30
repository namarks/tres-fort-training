package com.nmarkspdx.tresfort.core

import java.time.LocalDate
import kotlinx.serialization.json.*
import kotlin.test.*

class PlanContractTest {
    private fun fixture(name: String): JsonObject =
        requireNotNull(javaClass.getResourceAsStream("/$name.json")).bufferedReader().use {
            Json.parseToJsonElement(it.readText()).jsonObject
        }

    private fun date(obj: JsonObject, key: String) = LocalDate.parse(obj.string(key))
    private fun strings(obj: JsonObject, key: String) =
        (obj[key] as? JsonArray)?.map { it.jsonPrimitive.content }.orEmpty()

    @Test fun calendarProjection() {
        val cases = fixture("CalendarProjection")
        for (v in cases.rows("weekdays")) {
            assertEquals(v.string("weekday"), PlanRules.weekday(date(v, "date")))
        }
        for (v in cases.rows("projections")) {
            val day = date(v, "date")
            val result = projectCalendar(day, day, date(v, "today"), v, null, strings(v, "live").toSet(),
                v.rows("sessions"), v.rows("trips"), emptyList(), emptyList()).singleOrNull()
            val name = v.string("name")
            assertEquals(v.string("expected_status"), result?.status ?: "none", name)
            assertEquals(v["expected_suppressed"] == JsonPrimitive(true), result?.suppressed == true, name)
            assertEquals(strings(v, "expected_extras"), result?.extras.orEmpty(), name)
            assertEquals(strings(v, "expected_sessions"), result?.additional.orEmpty().map { it.string("slot") }, name)
        }
    }

    @Test fun programWeeks() {
        val data = fixture("ProgramWeeks")
        for (v in data.rows("cases")) {
            val program = v.string("program")?.let { data.obj("programs")?.obj(it) }
            val day = date(v, "date")
            val pattern = PlanRules.weekOn(data.getValue("schedule").jsonObject, program, day)
            val weekday = PlanRules.weekday(day)
            assertEquals(v.long("expected_week")?.toInt(), PlanRules.weekIndex(program, day), v.string("name"))
            assertEquals(v.string("expected_workout"), PlanRules.main(pattern, weekday), v.string("name"))
            assertEquals(strings(v, "expected_extras"), PlanRules.extras(pattern, weekday), v.string("name"))
        }
    }

    @Test fun programTargets() {
        val data = fixture("ProgramTargets")
        for (v in data.rows("cases")) {
            val workout = JsonObject(mapOf("exercises" to data.getValue("slots")))
            val slot = PlanRules.workoutOn(workout, data.obj("program"), date(v, "date"))
                .rows("exercises").single { it.string("id") == v.string("slot") }
            val expected = v.getValue("expected").jsonObject
            assertEquals(expected, JsonObject(slot.filterKeys(expected::contains)), v.string("name"))
        }
    }

    /** A missing weekday and a null entry are both rest on the wire. */
    private fun assertWeek(expected: JsonObject, actual: JsonObject, name: String?) {
        for (day in PlanRules.weekdays) {
            assertEquals(PlanRules.main(expected, day), PlanRules.main(actual, day), name)
            assertEquals(PlanRules.extras(expected, day), PlanRules.extras(actual, day), name)
        }
        assertEquals(expected["label"], actual["label"], name)
        assertEquals(expected["targets"], actual["targets"], name)
    }

    @Test fun blockLayers() {
        val data = fixture("BlockLayers")
        for (kind in listOf("layer", "own_form")) {
            for (v in data.rows(kind)) {
                val program = v.getValue("program").jsonObject
                val output = if (kind == "layer") PlanRules.layerProgram(
                    program, v.getValue("before").jsonObject, v.getValue("after").jsonObject
                ) else PlanRules.ownForm(program, v.getValue("schedule").jsonObject)
                val expected = v.rows("expected_weeks")
                assertEquals(expected.size, output.rows("weeks").size)
                expected.zip(output.rows("weeks")).forEach { (want, got) -> assertWeek(want, got, v.string("name")) }
            }
        }
        for (v in data.rows("trimmed")) {
            val actual = PlanRules.trimmedSchedule(v.getValue("schedule").jsonObject,
                (v["workout_ids"] as? JsonArray)?.map { it.jsonPrimitive.content })
            val expected = v.obj("expected")
            if (expected == null) assertNull(actual) else assertWeek(expected, assertNotNull(actual), v.string("name"))
        }
    }

    @Test fun enduranceCoexistsWithPrimaryAndAdditionalSlots() {
        val day = LocalDate.parse("2026-11-30")
        fun obj(raw: String) = Json.parseToJsonElement(raw).jsonObject
        val event = obj("""{"id":"ride","date":"2026-11-30","kind":"ride","planned_duration_sec":1200}""")
        val activity = obj("""{"id":"ran","date":"2026-11-30","kind":"run","moving_time_sec":100}""")
        val primary = obj("""{"id":"p","date":"2026-11-30","status":"completed","workout_id":"lift"}""")
        val extra = obj("""{"id":"x","date":"2026-11-30","slot":1,"status":"planned","workout_id":"core"}""")
        val schedule = obj("""{"week":{"mon":"lift"},"extras":{"mon":["core"]}}""")
        fun project(today: LocalDate) = projectCalendar(day, day, today, schedule, null, setOf("lift","core"),
            listOf(extra,primary), emptyList(), listOf(event), listOf(activity)).single()
        val current = project(day)
        assertEquals("completed", current.status)
        assertEquals("ride", current.items.single().id)
        assertEquals(listOf(extra), current.additional)
        assertTrue(current.pendingExtras.isEmpty())
        val past = project(day.plusDays(1))
        assertEquals("ran", past.items.single().id)
        assertTrue(past.items.single().completed)
        assertTrue(past.additional.isEmpty())
    }
}
