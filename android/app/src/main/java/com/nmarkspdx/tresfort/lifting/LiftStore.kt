package com.nmarkspdx.tresfort.lifting

import android.content.Context
import com.nmarkspdx.tresfort.ApiException
import com.nmarkspdx.tresfort.SessionStorage
import java.security.MessageDigest
import java.time.LocalDate
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

typealias LiftRequest = suspend (method: String, path: String, body: JsonObject?) -> JsonObject

/** The journal and its outbox advance in one synchronous durable commit. No network reply writes
 * an old in-memory journal back over a later tap, a new attempt or a different member. */
internal class LiftStore(context: Context, val scope: LiftScope) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(accountFile(scope.account), Context.MODE_PRIVATE)
    private val storage = SessionStorage(appContext)
    private val key = "${scope.date}/${scope.slot}"
    private val aad = "lift:${scope.account}:${scope.date}:${scope.slot}"
    private val attemptedKey = "attempted|${scope.date}|${scope.slot}"
    private fun decode() = prefs.getString(key, null)?.let { stored ->
        val envelope = storage.openText(aad, stored)
        val split = envelope.indexOf('\n')
        check(split == 64) { "The saved workout could not be verified." }
        val raw = envelope.substring(split + 1)
        check(envelope.substring(0, split) == digest(raw)) { "The saved workout could not be verified." }
        Json.decodeFromString<LiftJournal>(raw).also { check(it.scope == scope) }
    }

    fun read() = synchronized(lock) { decode() }

    fun attemptedOpIds(): Set<String> = synchronized(lock) {
        prefs.getString(attemptedKey, null)
            ?.split(',')
            ?.filter { it.isNotBlank() }
            ?.toSet()
            .orEmpty()
    }

    private fun markAttempted(opId: String) = synchronized(lock) {
        val current = attemptedOpIds()
        if (opId !in current) {
            check(prefs.edit().putString(attemptedKey, (current + opId).joinToString(",")).commit()) {
                "Could not record workout sync state."
            }
        }
    }

    private fun pruneAttempted(remainingOpIds: Set<String>) = synchronized(lock) {
        val kept = attemptedOpIds().intersect(remainingOpIds)
        val edit = prefs.edit()
        if (kept.isEmpty()) edit.remove(attemptedKey) else edit.putString(attemptedKey, kept.joinToString(","))
        edit.commit()
    }

    fun watch(changed: () -> Unit): () -> Unit {
        val listener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, entry ->
            if (entry == key || entry == attemptedKey || entry == null) changed()
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    private fun save(journal: LiftJournal): LiftJournal {
        require(journal.scope == scope)
        val raw = Json.encodeToString(LiftJournal.serializer(), journal)
        val sealed = storage.sealText(aad, digest(raw) + "\n" + raw)
        val edit = prefs.edit().putString(key, sealed)
        // Only consuming the confirmed slot in an actual runner clears its creation receipt.
        val extra = extraKey(scope.date, journal.workout.id())
        if (scope.slot > 0 && journal.sessionId != null && prefs.getString(extra, null) == journal.sessionId) edit.remove(extra)
        check(edit.commit()) {
            "Could not save your workout on this device."
        }
        return journal
    }
    fun start(journal: LiftJournal) = synchronized(lock) {
        check(decode() == null) { "A saved workout already occupies this slot." }
        save(journal)
    }
    fun edit(identity: String, change: (LiftJournal) -> LiftJournal): LiftJournal = synchronized(lock) {
        val current = requireNotNull(decode()).also { check(it.identity == identity) { "The saved workout changed." } }
        val next = change(current)
        require(next.identity == identity)
        if (next == current) current else save(next)
    }

    fun editPendingLog(identity: String, setId: String, fields: JsonObject): LiftJournal = synchronized(lock) {
        val current = requireNotNull(decode()).also { check(it.identity == identity) { "The saved workout changed." } }
        val persistedAttempted = attemptedOpIds()
        val next = current.editPendingLog(setId, fields, persistedAttempted)
        require(next.identity == identity)
        if (next == current) current else save(next)
    }

    private fun nextOperationForDelivery(identity: String): Pair<LiftJournal, LiftOperation>? = synchronized(lock) {
        val journal = decode()?.takeIf { it.identity == identity } ?: return null
        val operation = journal.operations.firstOrNull() ?: return null
        if (operation.action == "log") markAttempted(operation.id)
        journal to operation
    }

    fun forget(identity: String) = synchronized(lock) {
        check(decode()?.identity == identity)
        check(prefs.edit().remove(key).remove(attemptedKey).commit()) { "Could not remove the local workout." }
    }

    suspend fun drain(identity: String, request: LiftRequest) = delivery.withLock {
        while (true) {
            val (journal, operation) = nextOperationForDelivery(identity) ?: break
            val result = try { deliver(journal, operation, request) }
            catch (conflict: ApiException) {
                if (conflict.status != 409 || operation.action !in setOf("correct", "finish")) throw conflict
                // A response can be lost after commit. Only fresh authenticated state can settle
                // a guarded correction whose old revision is no longer accepted.
                val fresh = request("GET", "/api/state", null)
                verifyCommitted(journal, operation, fresh) ?: throw conflict
            }
            val updated = edit(identity) { latest ->
                check(latest.operations.firstOrNull()?.id == operation.id) { "The saved workout changed." }
                acknowledge(latest, operation, result)
            }
            pruneAttempted(updated.operations.map { it.id }.toSet())
        }
    }

    companion object {
        private val lock = Any()
        private val delivery = Mutex()
        private fun digest(value: String) = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
        private fun accountFile(account: String) = "lift_v1_" + digest(account)
        private fun extraKey(date: String, workoutId: String) = "extra:$date:$workoutId"
        fun additionalId(context: Context, scope: LiftScope, workoutId: String): String = synchronized(lock) {
            val prefs = context.getSharedPreferences(accountFile(scope.account), Context.MODE_PRIVATE)
            val key = extraKey(scope.date, workoutId)
            prefs.getString(key, null) ?: newId().also { check(prefs.edit().putString(key, it).commit()) }
        }
        fun confirmExtra(context: Context, scope: LiftScope, workoutId: String, sessionId: String) = synchronized(lock) {
            val prefs = context.getSharedPreferences(accountFile(scope.account), Context.MODE_PRIVATE)
            val key = extraKey(scope.date, workoutId)
            if (prefs.getString(key, null) == sessionId) check(prefs.edit().remove(key).commit())
        }
        fun clear(context: Context, account: String) = synchronized(lock) {
            check(context.getSharedPreferences(accountFile(account), Context.MODE_PRIVATE).edit().clear().commit())
        }
        fun scopes(context: Context, account: String): List<LiftScope> = synchronized(lock) {
            val prefs = context.getSharedPreferences(accountFile(account), Context.MODE_PRIVATE)
            prefs.all.keys.mapNotNull { key ->
                val parts = key.split('/')
                val slot = parts.getOrNull(1)?.toIntOrNull()
                if (parts.size == 2 && slot != null && parts.first().matches(Regex("\\d{4}-\\d{2}-\\d{2}"))) {
                    LiftScope(account, parts.first(), slot)
                } else null
            }
        }
    }
}

private suspend fun deliver(journal: LiftJournal, op: LiftOperation, request: LiftRequest): JsonObject {
    if (op.action == "start") return request("POST", "/api/sessions", op.body)
    val sid = requireNotNull(journal.sessionId)
    return when (op.action) {
        "log" -> request("POST", "/api/sessions/$sid/sets", op.body)
        "correct" -> request("PATCH", "/api/sets/${requireNotNull(op.target)}", op.body)
        "discard" -> request("POST", "/api/sessions/$sid/discard?expected_attempt=${journal.attempt}", op.body)
        "finish" -> request("PATCH", "/api/sessions/$sid?expected_attempt=${journal.attempt}", op.body)
        else -> error("Unrecognized saved workout action.")
    }
}

internal fun verifyCommitted(journal: LiftJournal, operation: LiftOperation, fresh: JsonObject): JsonObject? {
    val session = fresh.rows("sessions").firstOrNull { it.string("id") == journal.sessionId && journal.accepts(it) } ?: return null
    if (session.string("status") == "discarded") return null
    if (operation.action == "finish") {
        if (session.string("status") != "completed") return null
        return session.takeIf { listOf("notes", "perceived_fatigue").all { key -> key !in operation.body || operation.body[key] == it[key] } }
    }
    if (operation.action != "correct") return null
    val row = fresh.rows("sets").firstOrNull { it.string("id") == operation.target &&
        it.string("session_id") == journal.sessionId && it.string("user_id") == journal.scope.account } ?: return null
    val baseline = operation.body.long("expected_updated_at") ?: return null
    if ((row.long("updated_at") ?: -1) < baseline) return null
    if (operation.body.flag("deleted")) return row.takeIf { it.long("deleted_at") != null }
    if (row.long("deleted_at") != null) return null
    val fieldsMatch = operation.body.filterKeys { !it.startsWith("expected_") }.all { (key, value) ->
        val observed = row[key]
        if (key in setOf("weight", "reps", "rpe", "duration_s") && value !is JsonNull) {
            (observed as? JsonPrimitive)?.doubleOrNull == value.jsonPrimitive.doubleOrNull
        } else observed == value
    }
    return row.takeIf { fieldsMatch }
}

internal fun acknowledge(journal: LiftJournal, op: LiftOperation, response: JsonObject): LiftJournal {
    require(journal.operations.firstOrNull() == op)
    fun validateSession(row: JsonObject, statuses: Set<String>) {
        check(journal.accepts(row) && row.string("status") in statuses) { "The workout attempt changed. Refresh to review." }
    }
    val remaining = journal.operations.drop(1)
    val ack = when (op.action) {
        "start" -> {
            validateSession(response, setOf("planned", "in_progress"))
            journal.copy(sessionId = response.id(), session = response)
        }
        "log" -> {
            val session = response["session"]?.jsonObject ?: error("Missing session confirmation.")
            val row = response["set"]?.jsonObject ?: error("Missing set confirmation.")
            validateSession(session, setOf("planned", "in_progress", "completed"))
            check(row.id() == op.id && row.string("session_id") == journal.sessionId &&
                row.string("user_id") == journal.scope.account && row.long("updated_at") != null)
            journal.observed(listOf(row)).copy(session = if ((session.long("updated_at") ?: -1) >=
                (journal.session?.long("updated_at") ?: -1)) session else journal.session)
        }
        "correct" -> {
            check(response.id() == op.target && response.string("session_id") == journal.sessionId &&
                response.string("user_id") == journal.scope.account && response.long("updated_at") != null)
            journal.observed(listOf(response))
        }
        "discard" -> {
            validateSession(response, setOf("discarded")); journal.copy(finished = true, session = response)
        }
        "finish" -> {
            validateSession(response, setOf("completed")); journal.copy(finished = true, session = response)
        }
        else -> error("Unrecognized saved workout action.")
    }
    return ack.copy(operations = remaining)
}

/** Call with the current account's bearer-bound request adapter when the app regains connectivity.
 * A single conflicted date does not prevent transmitting a sibling's work. */
suspend fun retryPendingLifts(context: Context, accountId: String, request: LiftRequest) {
    for (scope in LiftStore.scopes(context, accountId)) {
        try {
            val store = LiftStore(context, scope)
            val journal = store.read() ?: continue
            if (journal.operations.isNotEmpty()) store.drain(journal.identity, request)
        } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (_: Exception) { /* Keep this exact operation for review in the runner. */ }
    }
}

/** Resumable days include drafts that have not produced a session on the Worker. */
fun savedLiftDates(context: Context, accountId: String): List<Pair<LocalDate, Int>> =
    LiftStore.scopes(context, accountId).filter { scope ->
        runCatching { LiftStore(context, scope).read()?.finished != true }.getOrDefault(true)
    }.map { LocalDate.parse(it.date) to it.slot }.sortedWith(compareByDescending<Pair<LocalDate, Int>> { it.first }.thenBy { it.second })

/** True if an unfinished local freestyle journal already occupies this account/date/slot. */
fun isSavedFreestyleLift(context: Context, accountId: String, date: LocalDate, slot: Int): Boolean =
    runCatching { LiftStore(context, LiftScope(accountId, date.toString(), slot)).read()?.freestyle == true }.getOrDefault(false)

/** End the member's lock-screen UI when switching accounts. */
fun dismissLiftNotifications(context: Context, accountId: String) {
    LiftStore.scopes(context, accountId).forEach { showRest(context, it, 0) }
}

/** Clear only after confirmed account deletion; ordinary sign-out retains unsent logs. */
fun clearLifts(context: Context, accountId: String) {
    dismissLiftNotifications(context, accountId)
    LiftStore.clear(context, accountId)
}

/** Allocate a scheduled extra on the Worker. Persist its UUID before the first send. The same
 * member/day/workout choice replays that UUID until the accepted slot is mounted durably. */
suspend fun createAdditionalLift(context: Context, accountId: String, date: LocalDate, planId: String,
                                 workoutId: String, request: LiftRequest, clientId: String? = null): JsonObject {
    require(planId.isNotBlank() && workoutId.isNotBlank())
    val scope = LiftScope(accountId, date.toString(), 0)
    val id = clientId ?: LiftStore.additionalId(context, scope, workoutId)
    val session = request("POST", "/api/sessions", buildJsonObject {
        put("id", id); put("kind", "planned"); put("additional", true); put("expected_attempt", 0)
        put("date", scope.date); put("workout_id", workoutId)
    })
    val slot = requireNotNull(session.long("slot")).also { require(it in 1..Int.MAX_VALUE.toLong()) }
    check(session.id() == id && scope.copy(slot = slot.toInt()).owns(session))
    check(session.string("plan_id") == planId && session.string("workout_id") == workoutId &&
        session.string("kind") == "planned" && session.long("attempt") == 0L &&
        session.string("status") in setOf("planned", "in_progress")) {
        "This additional workout changed. Refresh the calendar to review it."
    }
    return session
}

/** Call only with both the creation ACK and a matching row in a newly refreshed account snapshot. */
fun confirmAdditionalLift(context: Context, accountId: String, date: LocalDate, workoutId: String,
                          receipt: JsonObject, observedSession: JsonObject): Boolean {
    val slot = observedSession.long("slot") ?: return false
    if (slot !in 1..Int.MAX_VALUE.toLong()) return false
    val scope = LiftScope(accountId, date.toString(), slot.toInt())
    if (!scope.owns(receipt) || !scope.owns(observedSession) || receipt.id() != observedSession.string("id") ||
        observedSession.string("workout_id") != workoutId || receipt.string("workout_id") != workoutId ||
        observedSession.long("attempt") != receipt.long("attempt") || observedSession.string("status") !in setOf("planned", "in_progress")) return false
    LiftStore.confirmExtra(context, scope, workoutId, receipt.id())
    return true
}

/** Allocate an additional freestyle lift slot with an immutable client UUID receipt. */
suspend fun createAdditionalFreestyleLift(
    context: Context,
    accountId: String,
    date: LocalDate,
    planId: String,
    request: LiftRequest,
    clientId: String? = null,
): JsonObject {
    require(planId.isNotBlank())
    val scope = LiftScope(accountId, date.toString(), 0)
    val id = clientId ?: LiftStore.additionalId(context, scope, "freestyle")
    val session = request("POST", "/api/sessions", buildJsonObject {
        put("id", id)
        put("kind", "freestyle")
        put("additional", true)
        put("expected_attempt", 0)
        put("date", scope.date)
    })
    val slot = requireNotNull(session.long("slot")).also { require(it in 1..Int.MAX_VALUE.toLong()) }
    check(session.id() == id && scope.copy(slot = slot.toInt()).owns(session))
    check(session.string("plan_id") == planId && session.string("kind") == "freestyle" &&
        session.long("attempt") == 0L && session.string("status") in setOf("planned", "in_progress")) {
        "This freestyle workout changed. Refresh the calendar to review it."
    }
    return session
}

fun confirmAdditionalFreestyleLift(
    context: Context,
    accountId: String,
    date: LocalDate,
    receipt: JsonObject,
    observedSession: JsonObject,
): Boolean {
    val slot = observedSession.long("slot") ?: return false
    if (slot !in 1..Int.MAX_VALUE.toLong()) return false
    val scope = LiftScope(accountId, date.toString(), slot.toInt())
    if (!scope.owns(receipt) || !scope.owns(observedSession) || receipt.id() != observedSession.string("id") ||
        observedSession.string("kind") != "freestyle" || receipt.string("kind") != "freestyle" ||
        observedSession.long("attempt") != receipt.long("attempt") ||
        observedSession.string("status") !in setOf("planned", "in_progress")) return false
    LiftStore.confirmExtra(context, scope, "freestyle", receipt.id())
    return true
}
