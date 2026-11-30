package com.nmarkspdx.tresfort.core

import java.time.LocalDate
import kotlinx.serialization.json.*

/** A complete read model for one signed-in account. The caller serializes pulls
 * and persists this envelope atomically. A cached read is never a write receipt. */
class TrainingSnapshot private constructor(val accountId: String, val state: JsonObject) {
    val plan: JsonObject? get() = state.obj("plan")
    val planVersion: Long get() = state.long("plan_version")!!
    val serverTime: Long get() = state.long("server_time")!!

    private val program: JsonObject? by lazy {
        val meta = plan?.string("meta") ?: return@lazy null
        runCatching { Json.parseToJsonElement(meta).jsonObject.obj("program") }.getOrNull()
    }

    fun encode(): JsonObject = buildJsonObject {
        put("format", 1)
        put("account_id", accountId)
        put("state", state)
    }

    /** Both rows read concurrently with a prior pull and same-ms writes must
     * be replayable. Every collection in this envelope advanced together. */
    fun syncQuery(): String {
        val cursor = (serverTime - 1).coerceAtLeast(0)
        val external = if (state.long("external_sync_cursors_version") == 2L) cursor else 0
        return "?since=$planVersion&sets_since=$cursor&events_since=$external&activities_since=$external&log_since=$cursor"
    }

    fun workoutOn(workoutId: String, date: LocalDate): JsonObject? {
        val workout = plan?.rows("workouts")?.firstOrNull { it.string("id") == workoutId } ?: return null
        return PlanRules.workoutOn(workout, program, date)
    }

    fun calendar(from: LocalDate, to: LocalDate, today: LocalDate): List<CalendarDay> {
        val liveIds = plan?.rows("workouts").orEmpty().filter { it.long("archived_at") == null }
            .mapNotNull { it.string("id") }.toSet()
        return projectCalendar(from, to, today, plan?.obj("schedule") ?: emptyObject, program, liveIds,
            state.rows("sessions"), plan?.rows("trips").orEmpty(), state.rows("external_events"),
            state.rows("external_activities"))
    }

    companion object {
        private val collections = listOf("sessions", "sets", "activities", "external_events", "external_activities")

        /** Unknown or damaged cache formats force a full pull. */
        fun restore(accountId: String, encoded: JsonObject): TrainingSnapshot? = runCatching {
            require(encoded.long("format") == 1L && encoded.string("account_id") == accountId)
            merge(accountId, null, encoded.getValue("state").jsonObject)
        }.getOrNull()

        /** For a full pull pass null even if a prior read model is on screen.
         * A delta is meaningful only against the snapshot used to request it. */
        fun merge(accountId: String, previous: TrainingSnapshot?, response: JsonObject): TrainingSnapshot {
            require(accountId.isNotBlank() && (previous == null || previous.accountId == accountId)) {
                "Training state belongs to another account"
            }
            val time = requireNotNull(response.long("server_time"))
            require(time > 0 && time >= (previous?.serverTime ?: 0L)) { "Training state is out of order" }
            val version = requireNotNull(response.long("plan_version"))
            require(version >= 0 && response.containsKey("plan"))
            val tree = when (val incoming = response["plan"]) {
                is JsonObject -> {
                    require(incoming.string("user_id") == accountId && incoming.long("version") == version)
                    require(!incoming.string("id").isNullOrBlank() && incoming["workouts"] is JsonArray)
                    incoming.rows("workouts").forEach {
                        require(!it.string("id").isNullOrBlank() && it["exercises"] is JsonArray)
                    }
                    incoming
                }
                JsonNull -> when {
                    version == 0L -> null
                    previous != null && previous.planVersion == version && previous.plan != null -> previous.plan
                    else -> throw IllegalArgumentException("A full training plan is required")
                }
                else -> throw IllegalArgumentException("Invalid training plan")
            }
            val combined = response.toMutableMap()
            combined["plan"] = tree ?: JsonNull
            for (key in collections) {
                val external = key.startsWith("external_")
                // Older API versions cannot advance external cursors safely.
                val delta = previous != null && previous.serverTime > 1 &&
                    (!external || previous.state.long("external_sync_cursors_version") == 2L)
                val revisions = if (external) "synced_at" else "updated_at"
                val records = linkedMapOf<String, JsonObject>()
                if (delta) previous!!.state.rows(key).forEach { records[it.getValue("id").jsonPrimitive.content] = it }
                val incoming = response[key] as? JsonArray ?: throw IllegalArgumentException("Missing $key")
                for (element in incoming) {
                    val row = element.jsonObject
                    val id = requireNotNull(row.string("id")).also { require(it.isNotBlank()) }
                    require(row.string("user_id") == accountId) { "$key belongs to another account" }
                    val revision = requireNotNull(row.long(revisions))
                    if (revision < (records[id]?.long(revisions) ?: 0L)) continue
                    if (row["deleted_at"] != null && row["deleted_at"] != JsonNull) records.remove(id)
                    else records[id] = row
                }
                combined[key] = JsonArray(records.values.toList())
            }
            return TrainingSnapshot(accountId, JsonObject(combined))
        }
    }
}
