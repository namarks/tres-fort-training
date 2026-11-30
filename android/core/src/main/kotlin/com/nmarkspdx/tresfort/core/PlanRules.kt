package com.nmarkspdx.tresfort.core

import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlinx.serialization.json.*

internal val emptyObject = JsonObject(emptyMap())
internal fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
internal fun JsonObject.rows(key: String): List<JsonObject> =
    (this[key] as? JsonArray)?.map { it.jsonObject }.orEmpty()
internal fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull
private fun JsonObject.strings(key: String): List<String> =
    (this[key] as? JsonArray)?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty()
private fun JsonObject.updated(key: String, value: JsonElement) = JsonObject(this + (key to value))

/** Mirrors calendarProjection.ts, programTargets.ts and programLayers.ts. The stored
 * program week is the entire day, including its repeating workouts. */
object PlanRules {
    val weekdays = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    fun weekday(date: LocalDate): String = weekdays[date.dayOfWeek.value - 1]

    fun weekIndex(program: JsonObject?, date: LocalDate): Int? {
        val weeks = program?.get("weeks") as? JsonArray ?: return null
        val start = program.string("start")?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return null
        val days = ChronoUnit.DAYS.between(start, date)
        if (days < 0 || weeks.isEmpty()) return null
        val index = days / 7
        return when {
            program["repeat"] == JsonPrimitive(true) -> (index % weeks.size).toInt()
            index < weeks.size -> index.toInt()
            else -> null
        }
    }

    fun weekOn(schedule: JsonObject, program: JsonObject?, date: LocalDate): JsonObject =
        weekIndex(program, date)?.let { program!!.getValue("weeks").jsonArray[it].jsonObject } ?: schedule

    fun main(week: JsonObject, weekday: String): String? = week.obj("week")?.string(weekday)
    fun extras(week: JsonObject, weekday: String): List<String> = week.obj("extras")?.strings(weekday).orEmpty()
    private fun entries(week: JsonObject, day: String) = listOfNotNull(main(week, day)) + extras(week, day)

    private val targetFields = setOf("target_sets", "target_reps", "target_reps_max", "target_rpe",
        "target_weight", "target_weight_unit", "target_duration_s", "run_steps")

    fun workoutOn(workout: JsonObject, program: JsonObject?, date: LocalDate): JsonObject {
        val week = weekOn(emptyObject, program, date)
        val targets = week.obj("targets") ?: return workout
        return workout.updated("exercises", JsonArray(workout.rows("exercises").map { slot ->
            val target = slot.string("id")?.let { targets.obj(it) }
            if (target == null) return@map slot
            val effective = JsonObject(slot + target.filterKeys {
                it in targetFields && (it != "run_steps" || slot.string("exercise_id") == "ex_outdoor_run")
            })
            val maximum = effective.long("target_reps_max")
            if (maximum != null && maximum < (effective.long("target_reps") ?: 0)) {
                effective.updated("target_reps_max", JsonNull)
            } else effective
        }))
    }

    private data class Day(val main: String?, val extras: List<String>)
    private fun buildWeek(stored: JsonObject, choose: (String) -> Day): JsonObject {
        val main = mutableMapOf<String, JsonElement>()
        val extra = mutableMapOf<String, JsonElement>()
        for (day in weekdays) {
            val entry = choose(day)
            main[day] = JsonPrimitive(entry.main)
            if (entry.extras.isNotEmpty()) extra[day] = JsonArray(entry.extras.map(::JsonPrimitive))
        }
        return buildJsonObject {
            stored["label"]?.let { put("label", it) }
            put("week", JsonObject(main))
            if (extra.isNotEmpty()) put("extras", JsonObject(extra))
            stored["targets"]?.let { put("targets", it) }
        }
    }

    /** Recompose saved block weeks after the repeating schedule changes. */
    fun layerProgram(program: JsonObject, before: JsonObject, after: JsonObject): JsonObject {
        if (program["workout_ids"] !is JsonArray) return program
        val listed = program.strings("workout_ids").toSet()
        return program.updated("weeks", JsonArray(program.rows("weeks").map { stored ->
            buildWeek(stored) { day ->
                val repeating = entries(before, day)
                fun owned(id: String) = id in listed || id !in repeating
                val ownMain = main(stored, day)?.takeIf(::owned)
                val standingMain = main(after, day)?.takeUnless(listed::contains)
                val main = ownMain ?: standingMain
                val extras = extras(stored, day).filter(::owned) +
                    listOfNotNull(standingMain).filter { ownMain != null } +
                    extras(after, day).filterNot(listed::contains)
                Day(main, extras.filterNot { it == main }.distinct().take(4))
            }
        }))
    }

    fun ownForm(program: JsonObject, schedule: JsonObject): JsonObject {
        if (program["workout_ids"] !is JsonArray) return program
        val listed = program.strings("workout_ids").toSet()
        return program.updated("weeks", JsonArray(program.rows("weeks").map { stored ->
            buildWeek(stored) { day ->
                val repeating = entries(schedule, day)
                val own = entries(stored, day).filter { it in listed || it !in repeating }
                Day(own.firstOrNull(), own.drop(1))
            }
        }))
    }

    fun trimmedSchedule(schedule: JsonObject, workoutIds: List<String>?): JsonObject? {
        if (workoutIds == null || weekdays.none { entries(schedule, it).any(workoutIds::contains) }) return null
        return buildWeek(emptyObject) { day ->
            Day(main(schedule, day)?.takeUnless(workoutIds::contains), extras(schedule, day).filterNot(workoutIds::contains))
        }
    }
}
