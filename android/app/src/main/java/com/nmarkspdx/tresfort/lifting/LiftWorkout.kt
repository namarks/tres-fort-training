package com.nmarkspdx.tresfort.lifting

import com.nmarkspdx.tresfort.core.PlanRules
import java.time.LocalDate
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

internal fun JsonObject.string(k: String) = (get(k) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.long(k: String) = (get(k) as? JsonPrimitive)?.longOrNull
internal fun JsonObject.number(k: String) = (get(k) as? JsonPrimitive)?.doubleOrNull
internal fun JsonObject.rows(k: String) = (get(k) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
internal fun JsonObject.flag(k: String) = string(k) in setOf("1", "true")
internal fun JsonObject.timed() = this["target_duration_s"]?.let { it !is JsonNull } == true ||
    string("exercise_modality") in setOf("timed", "cardio")
internal fun JsonObject.id() = requireNotNull(string("id"))
internal fun newId(): String = UUID.randomUUID().toString()
internal fun JsonObject.renderSet(): String = if (flag("is_timed")) "${long("duration_s") ?: 0} s" else
    "${long("reps") ?: 0} reps · ${number("weight") ?: 0.0} ${string("weight_unit") ?: "lb"}"

@Serializable
internal data class LiftScope(val account: String, val date: String, val slot: Int) {
    init { require(account.isNotBlank() && slot >= 0 && LocalDate.parse(date).toString() == date) }
    fun owns(session: JsonObject) = session.string("user_id") == account &&
        session.string("date") == date && session.long("slot") == slot.toLong()
}

@Serializable
internal data class LiftOperation(val id: String, val action: String, val body: JsonObject, val target: String? = null)

@Serializable
internal data class LiftJournal(
    val scope: LiftScope,
    val identity: String,
    val planId: String,
    val version: Int,
    val workout: JsonObject,
    val attempt: Long,
    val sessionId: String?,
    val session: JsonObject?,
    val rows: Map<String, JsonObject>,
    val operations: List<LiftOperation> = emptyList(),
    val skipped: Set<String> = emptySet(),
    val restUntil: Long = 0,
    val timedUntil: Long = 0,
    val finished: Boolean = false,
    val drafts: Map<String, String> = emptyMap(),
    val baseWorkout: JsonObject? = null,
    val program: JsonObject? = null,
    val feedbackBaseline: JsonObject? = null,
) {
    val slots get() = workout.rows("exercises").sortedBy { it.long("order_index") }
    val closing get() = finished || operations.any { it.action == "finish" || it.action == "discard" }

    fun accepts(row: JsonObject) = scope.owns(row) && row.string("plan_id") == planId &&
        row.long("attempt") == attempt && (sessionId == null || row.string("id") == sessionId) &&
        row.string("workout_id") == workout.id() && row.string("kind") != "freestyle"

    // A cache read may update presentation but can never acknowledge an operation.
    fun observed(all: List<JsonObject>, observedAt: Long = 0L): LiftJournal {
        if (sessionId == null) return this
        val merged = rows.toMutableMap()
        // Full account snapshots omit tombstones. Retain a local tombstone so an older
        // response cannot restore an already removed set, and never erase a newer ACK.
        if (observedAt > 0) {
            val ids = all.filter { it.string("user_id") == scope.account && it.string("session_id") == sessionId }
                .mapNotNull { it.string("id") }.toSet()
            for ((id, row) in rows) {
                if (id !in ids && row.long("deleted_at") == null && (row.long("updated_at") ?: Long.MAX_VALUE) < observedAt) {
                    merged[id] = JsonObject(row + buildJsonObject { put("updated_at", observedAt); put("deleted_at", observedAt) })
                }
            }
        }
        for (row in all) {
            if (row.string("user_id") != scope.account || row.string("session_id") != sessionId) continue
            val id = row.string("id") ?: continue
            val revision = row.long("updated_at") ?: continue
            if (revision >= (merged[id]?.long("updated_at") ?: -1)) merged[id] = row
        }
        return copy(rows = merged)
    }

    fun visibleSets(): List<JsonObject> {
        val merged = rows.toMutableMap()
        operations.filter { it.action == "log" }.forEach { merged.putIfAbsent(it.id, it.body) }
        return merged.values.filter { it.long("deleted_at") == null }.sortedBy { it.long("logged_at") }
    }

    fun count(slot: JsonObject) = visibleSets().count { it.string("template_exercise_id") == slot.id() }
    fun next(): JsonObject? {
        val remaining = slots.filter { it.id() !in skipped && count(it) < (it.long("target_sets") ?: 0L) }
        val first = remaining.firstOrNull() ?: return null
        val group = first.string("group_id") ?: return first
        return remaining.filter { it.string("group_id") == group }.minByOrNull { count(it) }
    }

    fun swaps(): JsonObject? {
        val value = session?.string("exercise_swaps") ?: return null
        return Json.parseToJsonElement(value).jsonObject.takeIf { it.long("attempt") == attempt }
    }

    fun effective(slot: JsonObject): JsonObject {
        val original = baseWorkout?.rows("exercises")?.firstOrNull { it.id() == slot.id() } ?: slot
        val replacement = swaps()?.rows("entries")?.firstOrNull { it["original"] == original }
            ?.get("replacement") as? JsonObject ?: return slot
        // The Worker clears movement-specific loads and cues in a swap. Apply explicit
        // week targets only after substituting the exact base slot, as on iOS.
        val single = JsonObject(workout + ("exercises" to JsonArray(listOf(replacement))))
        return PlanRules.workoutOn(single, program, LocalDate.parse(scope.date)).rows("exercises").single()
    }

    fun log(slotId: String, amount: Int, weight: Double, rpe: Double?, now: Long): LiftJournal {
        check(!closing)
        val original = requireNotNull(next()).also { check(it.id() == slotId) }
        val ex = effective(original)
        require(amount > 0 && weight.isFinite() && (rpe == null || rpe in 1.0..10.0))
        require(weight >= 0 || ex.string("exercise_modality") in setOf("bw", "timed"))
        val id = newId()
        val idx = (visibleSets().filter { it.string("template_exercise_id") == slotId }
            .maxOfOrNull { it.long("set_index") ?: 0 } ?: 0L) + 1
        val body = buildJsonObject {
            put("id", id); put("template_exercise_id", slotId); put("exercise_id", ex.string("exercise_id")!!)
            put("expected_attempt", attempt); put("logged_at", now); put("set_index", idx)
            put("is_warmup", ex.flag("is_warmup")); put("is_timed", ex.timed())
            put("weight", weight); put("weight_unit", ex.string("target_weight_unit") ?: "lb")
            put("reps", if (ex.timed()) 0 else amount)
            if (ex.timed()) put("duration_s", amount)
            if (rpe != null) put("rpe", rpe)
            putJsonObject("prescription") { put("plan_id", planId); put("version", version); put("day_id", workout.id()) }
        }
        val saved = copy(operations = operations + LiftOperation(id, "log", body), timedUntil = 0)
        val next = saved.next()
        val group = original.string("group_id")
        val seconds = when {
            next == null -> 0
            group == null -> original.long("rest_seconds") ?: 0
            next.string("group_id") == group && saved.count(next) < saved.count(original) ->
                original.long("group_transition_seconds") ?: 0
            else -> original.long("group_rest_seconds") ?: 0
        }
        return saved.copy(restUntil = if (seconds > 0) now + seconds * 1000 else 0)
    }

    fun correct(row: JsonObject, fields: JsonObject): LiftJournal {
        check(!closing && operations.none { it.target == row.id() })
        val ack = requireNotNull(rows[row.id()])
        check(ack.long("updated_at") == row.long("updated_at") && sessionId != null)
        val body = buildJsonObject {
            fields.forEach { (key, value) -> put(key, value) }
            put("expected_session_id", sessionId); put("expected_attempt", attempt)
            put("expected_updated_at", requireNotNull(ack.long("updated_at")))
        }
        return copy(operations = operations + LiftOperation(newId(), "correct", body, row.id()))
    }

    private fun feedback() = buildJsonObject {
        put("notes", session?.string("notes")); put("perceived_fatigue", session?.long("perceived_fatigue"))
    }

    fun draft(key: String, value: String) = copy(drafts = drafts + (key to value),
        feedbackBaseline = feedbackBaseline ?: if (key == "notes" || key == "fatigue") feedback() else null)

    fun finish(notes: String, fatigue: Int?, feedbackEdited: Boolean): LiftJournal {
        check(!closing)
        require(fatigue == null || fatigue in 1..10)
        val payload = buildJsonObject {
            put("status", "completed")
            if (feedbackEdited) {
                put("notes", notes.takeIf { it.isNotBlank() }); put("perceived_fatigue", fatigue)
                put("expected_feedback", feedbackBaseline ?: feedback())
            }
        }
        return copy(operations = operations + LiftOperation(newId(), "finish", payload), restUntil = 0, timedUntil = 0)
    }

    fun discard(): LiftJournal {
        check(!finished && operations.none { it.action == "discard" })
        // Keep only identity resolution and the attempt-guarded terminal action. A delayed set
        // reply cannot replace this new queue head, and a submitted set is tombstoned by discard.
        return copy(operations = operations.filter { it.action == "start" } +
            LiftOperation(newId(), "discard", JsonObject(emptyMap())), restUntil = 0, timedUntil = 0)
    }

    fun pendingRestart(observed: JsonObject): Boolean {
        val start = operations.firstOrNull()?.takeIf { it.action == "start" } ?: return false
        return start.body.flag("restart_discarded") && scope.owns(observed) && observed.string("status") == "discarded" &&
            observed.long("attempt") == start.body.long("expected_attempt") && observed.string("id") == sessionId
    }

    companion object {
        fun start(scope: LiftScope, planId: String, version: Int, workout: JsonObject, session: JsonObject?,
                  sets: List<JsonObject>, certified: Boolean, restartDiscarded: Boolean = false, plan: JsonObject? = null): LiftJournal {
            require(certified && planId.isNotBlank() && version > 0 && (scope.slot == 0 || session != null))
            val slots = workout.rows("exercises")
            require(slots.isNotEmpty() && slots.distinctBy { it.id() }.size == slots.size &&
                slots.all { it.string("exercise_id") != null && (it.long("target_sets") ?: 0) > 0 })
            require(workout.string("one_time_date").let { it == null || it == scope.date })
            val observedAttempt = if (session == null) 0 else requireNotNull(session.long("attempt"))
            require(!restartDiscarded || session?.string("status") == "discarded")
            val attempt = if (restartDiscarded) Math.addExact(observedAttempt, 1L) else observedAttempt
            require(session == null || scope.owns(session) && session.string("plan_id") == planId &&
                (session.string("status") in setOf("planned", "in_progress") || restartDiscarded) && session.string("kind") != "freestyle" &&
                (session.string("workout_id") == workout.id() || session.string("workout_id") == null && scope.slot == 0 && session.string("status") == "planned"))
            val base = plan?.rows("workouts")?.single { it.id() == workout.id() }
            val program = plan?.string("meta")?.let { Json.parseToJsonElement(it).jsonObject["program"] as? JsonObject }
            if (plan != null) {
                require(plan.string("user_id") == scope.account && plan.id() == planId && plan.long("version") == version.toLong())
                require(PlanRules.workoutOn(requireNotNull(base), program, LocalDate.parse(scope.date)) == workout)
            }
            return LiftJournal(scope, newId(), planId, version, workout, attempt, session?.id(), session.takeUnless { restartDiscarded }, emptyMap(),
                // Resolve the selected workout and claim this attempt before sending any set or finish.
                listOf(LiftOperation(newId(), "start", buildJsonObject {
                    put("date", scope.date); put("slot", scope.slot); put("workout_id", workout.id()); put("expected_attempt", observedAttempt)
                    if (restartDiscarded) put("restart_discarded", true)
                })), baseWorkout = base, program = program).observed(if (restartDiscarded) emptyList() else sets)
        }
    }
}
