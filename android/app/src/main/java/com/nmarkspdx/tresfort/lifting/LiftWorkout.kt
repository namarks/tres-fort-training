package com.nmarkspdx.tresfort.lifting

import com.nmarkspdx.tresfort.core.PlanRules
import java.text.NumberFormat
import java.time.LocalDate
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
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

internal fun formatCanonicalNumber(value: Double): String = formatLoadNumber(value, Locale.ROOT)

internal fun parseLoadInput(text: String): Double? {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return null
    val normalized = if ('.' !in trimmed && trimmed.count { it == ',' } == 1) {
        trimmed.replace(',', '.')
    } else trimmed
    return normalized.toDoubleOrNull()?.takeIf { it.isFinite() }
}

internal fun formatLoadNumber(value: Double, locale: Locale = Locale.getDefault()): String {
    val nf = NumberFormat.getNumberInstance(locale).apply {
        isGroupingUsed = false
        maximumFractionDigits = 2
        minimumFractionDigits = 0
    }
    return nf.format(if (abs(value) < 1e-9) 0.0 else value)
}

internal fun formatSecondsShort(seconds: Long): String = when {
    seconds < 60 -> "${seconds}s"
    seconds % 60L == 0L -> "${seconds / 60}m"
    else -> "${seconds / 60}m ${seconds % 60}s"
}

internal fun JsonObject.renderSet(locale: Locale = Locale.getDefault()): String {
    val unit = string("weight_unit") ?: "lb"
    val w = number("weight") ?: 0.0
    if (flag("is_timed")) {
        val dur = formatSecondsShort((long("duration_s") ?: long("reps") ?: 0L).coerceAtLeast(0L))
        return if (w > 0) "$dur · ${formatLoadNumber(w, locale)} $unit" else dur
    }
    val reps = long("reps") ?: 0L
    return when {
        w > 0 -> "$reps × ${formatLoadNumber(w, locale)} $unit"
        w < 0 -> "$reps × BW−${formatLoadNumber(-w, locale)} $unit"
        else -> "$reps reps"
    }
}

internal data class LastExercisePerformance(
    val label: String,
    val weight: Double?,
    val weightUnit: String?,
    val reps: Int?,
    val durationSeconds: Int?,
)

/**
 * Finds the most recent non-deleted, non-warmup set for [exerciseId] from a prior session
 * with the same timed/reps measure so the runner can display "last time 8 × 48 lb".
 */
internal fun lastTimePerformance(
    exerciseId: String,
    allSets: List<JsonObject>,
    excludeSessionId: String?,
    isTimed: Boolean,
    locale: Locale = Locale.getDefault(),
): LastExercisePerformance? {
    val prior = allSets
        .asSequence()
        .filter { row ->
            row.long("deleted_at") == null &&
                !row.flag("is_warmup") &&
                row.string("exercise_id") == exerciseId &&
                (excludeSessionId == null || row.string("session_id") != excludeSessionId) &&
                row.flag("is_timed") == isTimed
        }
        .maxWithOrNull(
            compareBy<JsonObject> { it.long("logged_at") ?: 0L }
                .thenBy { it.long("set_index") ?: 0L }
        ) ?: return null
    val unit = prior.string("weight_unit") ?: "lb"
    val w = prior.number("weight")
    val reps = prior.long("reps")?.toInt()
    val duration = prior.long("duration_s")?.toInt() ?: reps
    val label = prior.renderSet(locale)
    return LastExercisePerformance(
        label = label,
        weight = w,
        weightUnit = unit,
        reps = if (isTimed) null else reps,
        durationSeconds = if (isTimed) duration else null,
    )
}

/** Builds a synthetic local runner slot from a catalog exercise row for freestyle lifting. */
internal fun freestyleSlotFromCatalog(
    exercise: JsonObject,
    orderIndex: Int,
    previous: LastExercisePerformance? = null,
): JsonObject {
    val exId = exercise.id()
    val modality = exercise.string("modality") ?: "weight"
    val timed = modality == "timed" || modality == "cardio"
    val defaultDuration = if (modality == "cardio") 300 else 30
    return buildJsonObject {
        put("id", exId)
        put("exercise_id", exId)
        put("exercise_name", exercise.string("name") ?: exId)
        put("order_index", orderIndex)
        put("target_sets", 1)
        put("target_reps", if (timed) 1 else (previous?.reps ?: 8).coerceAtLeast(1))
        if (timed) put("target_duration_s", (previous?.durationSeconds ?: defaultDuration).coerceAtLeast(1))
        put("target_weight", previous?.weight ?: 0.0)
        put("target_weight_unit", previous?.weightUnit ?: "lb")
        put("rest_seconds", 120)
        put("is_warmup", false)
        put("exercise_modality", modality)
        exercise.string("laterality")?.let { put("exercise_laterality", it) }
        exercise.string("load_mode")?.let { put("exercise_load_mode", it) }
    }
}

/**
 * Returns true only when slot 0 on [date] is completely unoccupied — no raw server session
 * (including discarded/skipped/completed rows hidden by calendar projection), no scheduled
 * primary workout, and no unfinished local draft on slot 0. Otherwise callers must allocate
 * an additional freestyle slot so discarded/existing slots are never reused.
 */
internal fun canStartFreestyleOnPrimarySlot(
    sessions: List<JsonObject>,
    projectedPrimary: JsonObject?,
    projectedWorkoutId: String?,
    pendingSlotsOnDate: Set<Int>,
    date: LocalDate,
): Boolean {
    if (projectedPrimary != null || projectedWorkoutId != null || 0 in pendingSlotsOnDate) return false
    val key = date.toString()
    val rawSlotZero = sessions.firstOrNull {
        it.string("date") == key && (it.long("slot") ?: 0L) == 0L
    }
    return rawSlotZero == null
}

/**
 * Determines whether the local saved journal disagrees with the current snapshot and
 * requires live refresh/verification before logging further sets.
 *
 * A confirmed server session stored on [saved] (e.g. POST /api/sessions succeeded before
 * GET /api/state persisted) is NOT a mismatch while the cached snapshot predates it.
 */
internal fun isLiftStateMismatch(
    saved: LiftJournal,
    planId: String,
    workout: JsonObject?,
    session: JsonObject?,
    certified: Boolean,
    mountedIdentity: String?,
    observedAt: Long,
): Boolean {
    if (planId != saved.planId || !certified) return true
    if (!saved.freestyle && workout != saved.workout) return true
    if (session == null) {
        if (saved.sessionId == null) return saved.scope.slot != 0
        if (mountedIdentity == saved.identity) return false
        val confirmed = saved.session
        if (confirmed != null &&
            saved.accepts(confirmed) &&
            confirmed.string("status") in setOf("planned", "in_progress")
        ) {
            val confirmedAt = confirmed.long("updated_at")
            if (observedAt == 0L || (confirmedAt != null && confirmedAt >= observedAt)) {
                return false
            }
        }
        return true
    }
    if (saved.pendingRestart(session)) return false
    if (!saved.scope.owns(session)) return true
    if (session.string("plan_id") != saved.planId) return true
    if (saved.freestyle != (session.string("kind") == "freestyle")) return true
    if (session.long("attempt") != saved.attempt) return true
    if (saved.sessionId != null && session.string("id") != saved.sessionId) return true
    if (!saved.freestyle && session.string("workout_id")?.let { it != saved.workout.id() } == true) return true
    if (session.string("status") !in setOf("planned", "in_progress")) return true
    return false
}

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
    val focusedSlotId: String? = null,
    val freestyle: Boolean = false,
) {
    val slots get() = workout.rows("exercises").sortedBy { it.long("order_index") }
    val closing get() = finished || operations.any { it.action == "finish" || it.action == "discard" }

    fun accepts(row: JsonObject): Boolean {
        if (!scope.owns(row) || row.string("plan_id") != planId || row.long("attempt") != attempt) return false
        if (sessionId != null && row.string("id") != sessionId) return false
        return if (freestyle) {
            row.string("kind") == "freestyle" && row.string("workout_id") == null
        } else {
            row.string("workout_id") == workout.id() && row.string("kind") != "freestyle"
        }
    }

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

    fun setsForSlot(slot: JsonObject): List<JsonObject> {
        val all = visibleSets()
        return if (freestyle) {
            val exId = slot.string("exercise_id")
            all.filter { it.string("exercise_id") == exId }
        } else {
            all.filter { it.string("template_exercise_id") == slot.id() }
        }
    }

    fun count(slot: JsonObject) = setsForSlot(slot).size

    fun next(): JsonObject? {
        if (freestyle) return slots.lastOrNull()
        val remaining = slots.filter { it.id() !in skipped && count(it) < (it.long("target_sets") ?: 0L) }
        val first = remaining.firstOrNull() ?: return null
        val group = first.string("group_id") ?: return first
        return remaining.filter { it.string("group_id") == group }.minByOrNull { count(it) }
    }

    /** Currently displayed exercise slot (honors explicit out-of-order focus, else falls back to [next]). */
    fun activeSlot(): JsonObject? {
        if (focusedSlotId != null) {
            slots.firstOrNull { it.id() == focusedSlotId }?.let { return it }
        }
        return next()
    }

    /** Look-ahead exercise label for "Next: …" footer beneath Sets. */
    fun upcomingAfter(current: JsonObject?): JsonObject? {
        if (freestyle || current == null) return null
        val ordered = slots
        val currentIdx = ordered.indexOfFirst { it.id() == current.id() }
        if (currentIdx < 0) return null
        val group = current.string("group_id")
        if (group != null) {
            val nextInGroup = ordered.filter {
                it.string("group_id") == group &&
                    it.id() != current.id() &&
                    it.id() !in skipped &&
                    count(it) < (it.long("target_sets") ?: 0L)
            }.minByOrNull { count(it) }
            if (nextInGroup != null) return nextInGroup
        }
        val tail = ordered.drop(currentIdx + 1) + ordered.take(currentIdx)
        return tail.firstOrNull {
            it.id() != current.id() &&
                (group == null || it.string("group_id") != group) &&
                it.id() !in skipped &&
                count(it) < (it.long("target_sets") ?: 0L)
        }
    }

    fun focus(slotId: String?): LiftJournal {
        require(slotId == null || slots.any { it.id() == slotId })
        return copy(
            focusedSlotId = slotId,
            skipped = if (slotId != null) skipped - slotId else skipped,
            timedUntil = 0,
        )
    }

    fun skipSlot(slotId: String): LiftJournal {
        require(slots.any { it.id() == slotId })
        return copy(
            skipped = skipped + slotId,
            focusedSlotId = if (focusedSlotId == slotId) null else focusedSlotId,
            timedUntil = 0,
        )
    }

    fun addFreestyleExercise(exercise: JsonObject, previous: LastExercisePerformance? = null): LiftJournal {
        require(freestyle && !closing)
        val exId = exercise.id()
        val existing = slots.firstOrNull { it.string("exercise_id") == exId }
        if (existing != null) {
            val modality = exercise.string("modality") ?: existing.string("exercise_modality") ?: "weight"
            val refreshed = JsonObject(
                existing + buildJsonObject {
                    exercise.string("name")?.let { put("exercise_name", it) }
                    put("exercise_modality", modality)
                    exercise.string("laterality")?.let { put("exercise_laterality", it) }
                    exercise.string("load_mode")?.let { put("exercise_load_mode", it) }
                }
            )
            val updatedSlots = slots.map { if (it.id() == existing.id()) refreshed else it }
            val updatedWorkout = JsonObject(workout + ("exercises" to JsonArray(updatedSlots)))
            return copy(workout = updatedWorkout).focus(existing.id())
        }
        val nextSlot = freestyleSlotFromCatalog(exercise, slots.size, previous)
        val updatedWorkout = JsonObject(workout + ("exercises" to JsonArray(slots + nextSlot)))
        return copy(workout = updatedWorkout, focusedSlotId = nextSlot.id(), timedUntil = 0)
    }

    fun swaps(): JsonObject? {
        val value = session?.string("exercise_swaps") ?: return null
        return Json.parseToJsonElement(value).jsonObject.takeIf { it.long("attempt") == attempt }
    }

    fun effective(slot: JsonObject): JsonObject {
        if (freestyle) return slot
        val original = baseWorkout?.rows("exercises")?.firstOrNull { it.id() == slot.id() } ?: slot
        val replacement = swaps()?.rows("entries")?.firstOrNull { it["original"] == original }
            ?.get("replacement") as? JsonObject ?: return slot
        // The Worker clears movement-specific loads and cues in a swap. Apply explicit
        // week targets only after substituting the exact base slot, as on iOS.
        val single = JsonObject(workout + ("exercises" to JsonArray(listOf(replacement))))
        return PlanRules.workoutOn(single, program, LocalDate.parse(scope.date)).rows("exercises").single()
    }

    fun log(
        slotId: String,
        amount: Int,
        weight: Double,
        rpe: Double?,
        now: Long,
        notes: String? = null,
    ): LiftJournal {
        check(!closing)
        val original = slots.firstOrNull { it.id() == slotId } ?: error("Unknown exercise slot.")
        val ex = effective(original)
        require(amount > 0 && weight.isFinite() && (rpe == null || rpe in 1.0..10.0))
        require(weight >= 0 || ex.string("exercise_modality") in setOf("bw", "timed"))
        val id = newId()
        val exId = requireNotNull(ex.string("exercise_id"))
        val idx = (visibleSets()
            .filter { if (freestyle) it.string("exercise_id") == exId else it.string("template_exercise_id") == slotId }
            .maxOfOrNull { it.long("set_index") ?: 0 } ?: 0L) + 1
        val body = buildJsonObject {
            put("id", id)
            if (freestyle) put("template_exercise_id", JsonNull) else put("template_exercise_id", slotId)
            put("exercise_id", exId)
            put("expected_attempt", attempt)
            put("logged_at", now)
            put("set_index", idx)
            put("is_warmup", ex.flag("is_warmup"))
            put("is_timed", ex.timed())
            put("weight", weight)
            put("weight_unit", ex.string("target_weight_unit") ?: "lb")
            put("reps", if (ex.timed()) 0 else amount)
            if (ex.timed()) put("duration_s", amount)
            if (rpe != null) put("rpe", rpe)
            notes?.trim()?.takeIf { it.isNotEmpty() }?.let { put("notes", it) }
            if (!freestyle) {
                putJsonObject("prescription") {
                    put("plan_id", planId)
                    put("version", version)
                    put("day_id", workout.id())
                }
            }
        }
        val withOp = copy(
            operations = operations + LiftOperation(id, "log", body),
            skipped = skipped - slotId,
            timedUntil = 0,
        )
        if (freestyle) {
            val restSec = original.long("rest_seconds") ?: 0L
            return withOp.copy(
                focusedSlotId = slotId,
                restUntil = if (restSec > 0) now + restSec * 1000 else 0,
            )
        }
        val group = original.string("group_id")
        val nextFocus: String?
        val seconds: Long
        if (group != null) {
            val groupRemaining = withOp.slots.filter {
                it.string("group_id") == group && it.id() !in withOp.skipped &&
                    withOp.count(it) < (it.long("target_sets") ?: 0L)
            }
            val groupNext = groupRemaining.minByOrNull { withOp.count(it) }
            nextFocus = if (focusedSlotId != null) groupNext?.id() else null
            val targetAfter = groupNext ?: withOp.next()
            seconds = when {
                targetAfter == null -> 0L
                groupNext != null && withOp.count(groupNext) < withOp.count(original) ->
                    original.long("group_transition_seconds") ?: 0L
                else -> original.long("group_rest_seconds") ?: 0L
            }
        } else {
            val doneWithSlot = withOp.count(original) >= (original.long("target_sets") ?: 0L)
            nextFocus = if (focusedSlotId == slotId && doneWithSlot) null else focusedSlotId
            val hasMore = nextFocus != null || withOp.next() != null
            seconds = if (hasMore) original.long("rest_seconds") ?: 0L else 0L
        }
        return withOp.copy(
            focusedSlotId = nextFocus,
            restUntil = if (seconds > 0) now + seconds * 1000 else 0,
        )
    }

    /**
     * A pending offline log op can be edited or removed in place only when it has not yet
     * been acknowledged AND could not have been transmitted over the network (either the
     * session itself hasn't been created yet or the op ID is not in [attemptedOpIds]).
     */
    fun canEditPendingLog(setId: String, attemptedOpIds: Set<String> = emptySet()): Boolean {
        if (closing || rows.containsKey(setId)) return false
        if (operations.none { it.action == "log" && it.id == setId }) return false
        return sessionId == null || setId !in attemptedOpIds
    }

    fun editPendingLog(
        setId: String,
        fields: JsonObject,
        attemptedOpIds: Set<String> = emptySet(),
    ): LiftJournal {
        check(canEditPendingLog(setId, attemptedOpIds)) { "This set is syncing and cannot be changed yet." }
        if (fields.flag("deleted")) {
            return copy(operations = operations.filterNot { it.action == "log" && it.id == setId })
        }
        val updatedOps = operations.map { op ->
            if (op.action != "log" || op.id != setId) op
            else {
                val nextMap = op.body.toMutableMap()
                fields.forEach { (key, value) ->
                    if (value is JsonNull) nextMap.remove(key) else nextMap[key] = value
                }
                op.copy(body = JsonObject(nextMap))
            }
        }
        return copy(operations = updatedOps)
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
        fun start(
            scope: LiftScope,
            planId: String,
            version: Int,
            workout: JsonObject,
            session: JsonObject?,
            sets: List<JsonObject>,
            certified: Boolean,
            restartDiscarded: Boolean = false,
            plan: JsonObject? = null,
        ): LiftJournal {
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
            val program = plan?.let { p ->
                (p["meta"] as? JsonObject)?.get("program") as? JsonObject
                    ?: p.string("meta")?.let { Json.parseToJsonElement(it).jsonObject["program"] as? JsonObject }
            }
            if (plan != null) {
                require(plan.string("user_id") == scope.account && plan.id() == planId && plan.long("version") == version.toLong())
                require(PlanRules.workoutOn(requireNotNull(base), program, LocalDate.parse(scope.date)) == workout)
            }
            return LiftJournal(
                scope = scope,
                identity = newId(),
                planId = planId,
                version = version,
                workout = workout,
                attempt = attempt,
                sessionId = session?.id(),
                session = session.takeUnless { restartDiscarded },
                rows = emptyMap(),
                // Resolve the selected workout and claim this attempt before sending any set or finish.
                operations = listOf(LiftOperation(newId(), "start", buildJsonObject {
                    put("date", scope.date); put("slot", scope.slot); put("workout_id", workout.id()); put("expected_attempt", observedAttempt)
                    if (restartDiscarded) put("restart_discarded", true)
                })),
                baseWorkout = base,
                program = program,
            ).observed(if (restartDiscarded) emptyList() else sets)
        }

        fun startFreestyle(
            scope: LiftScope,
            planId: String,
            version: Int,
            session: JsonObject?,
            sets: List<JsonObject>,
            certified: Boolean,
            initialSlots: List<JsonObject> = emptyList(),
            catalogById: Map<String, JsonObject> = emptyMap(),
        ): LiftJournal {
            require(certified && planId.isNotBlank() && version > 0 && (scope.slot == 0 || session != null))
            val observedAttempt = if (session == null) 0 else requireNotNull(session.long("attempt"))
            require(session == null || (scope.owns(session) &&
                session.string("plan_id") == planId &&
                session.string("status") in setOf("planned", "in_progress") &&
                session.string("kind") == "freestyle"))
            // Preserve exercises from any sets already logged in this freestyle session.
            val inferredSlots = if (initialSlots.isNotEmpty()) initialSlots else {
                val activeSets = sets.filter { it.long("deleted_at") == null }
                activeSets
                    .mapNotNull { it.string("exercise_id") }
                    .distinct()
                    .mapIndexed { idx, exId ->
                        val exSets = activeSets.filter { it.string("exercise_id") == exId }
                        val sample = exSets.last()
                        val catalog = catalogById[exId]
                        val timed = sample.flag("is_timed") ||
                            catalog?.string("modality") in setOf("timed", "cardio")
                        val hasNegativeLoad = exSets.any { (it.number("weight") ?: 0.0) < 0.0 }
                        val modality = catalog?.string("modality") ?: when {
                            timed -> "timed"
                            hasNegativeLoad -> "bw"
                            else -> "weight"
                        }
                        buildJsonObject {
                            put("id", exId)
                            put("exercise_id", exId)
                            put(
                                "exercise_name",
                                catalog?.string("name")
                                    ?: exId.removePrefix("ex_").replace('_', ' ').replaceFirstChar { it.titlecase() },
                            )
                            put("order_index", idx)
                            put("target_sets", 1)
                            put("target_reps", if (timed) 1 else (sample.long("reps") ?: 8).coerceAtLeast(1))
                            if (timed) put("target_duration_s", (sample.long("duration_s") ?: 30).coerceAtLeast(1))
                            put("target_weight", sample.number("weight") ?: 0.0)
                            put("target_weight_unit", sample.string("weight_unit") ?: "lb")
                            put("rest_seconds", 120)
                            put("is_warmup", false)
                            put("exercise_modality", modality)
                            catalog?.string("laterality")?.let { put("exercise_laterality", it) }
                            catalog?.string("load_mode")?.let { put("exercise_load_mode", it) }
                        }
                    }
            }
            val synthetic = buildJsonObject {
                put("id", "freestyle")
                put("name", "Freestyle")
                put("exercises", JsonArray(inferredSlots))
            }
            val ops = if (session != null && session.string("kind") == "freestyle" && session.string("status") == "in_progress") {
                emptyList()
            } else {
                listOf(LiftOperation(newId(), "start", buildJsonObject {
                    put("date", scope.date)
                    put("slot", scope.slot)
                    put("kind", "freestyle")
                    put("expected_attempt", observedAttempt)
                }))
            }
            return LiftJournal(
                scope = scope,
                identity = newId(),
                planId = planId,
                version = version,
                workout = synthetic,
                attempt = observedAttempt,
                sessionId = session?.id(),
                session = session,
                rows = emptyMap(),
                operations = ops,
                focusedSlotId = inferredSlots.lastOrNull()?.id(),
                freestyle = true,
            ).observed(sets)
        }
    }
}
