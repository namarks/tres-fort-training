package com.nmarkspdx.tresfort.lifting

import java.io.File
import kotlin.test.*
import kotlinx.serialization.json.*

class LiftJournalTest {
    private val scope = LiftScope("member", "2026-09-08", 0)
    private val example: JsonObject by lazy {
        val fixtures = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "ios/TresFortTests/Fixtures/ExerciseGroups.json") }.first(File::isFile)
        Json.parseToJsonElement(fixtures.readText()).jsonObject
    }
    private fun workout(): JsonObject {
        val slots = example.rows("slots").toMutableList()
        example.rows("groups").forEachIndexed { index, group ->
            group.getValue("member_indices").jsonArray.forEach { member ->
                val i = member.jsonPrimitive.int
                slots[i] = JsonObject(slots[i] + buildJsonObject {
                    put("group_id", "group-$index"); put("group_transition_seconds", group.long("transition_rest"))
                    put("group_rest_seconds", group.long("round_rest"))
                })
            }
        }
        return buildJsonObject { put("id", "lift"); put("exercises", JsonArray(slots)) }
    }
    private fun journal(s: LiftScope = scope, observed: JsonObject? = null, certified: Boolean = true) =
        LiftJournal.start(s, "plan", 5, workout(), observed, emptyList(), certified)
    private fun session(slot: Int = 0, attempt: Long = 0, status: String = "planned"): JsonObject = buildJsonObject {
        put("id", "session"); put("user_id", scope.account); put("date", scope.date); put("slot", slot)
        put("status", status); put("workout_id", "lift"); put("plan_id", "plan"); put("attempt", attempt); put("updated_at", 10)
    }

    @Test fun alternatingRoundsUsePhysicalSetIdsAndDistinctRests() {
        var state = journal()
        val order = mutableListOf<Int>()
        val spans = mutableListOf<Long>()
        for (i in 1..8) {
            val ex = state.next()!!
            order += state.slots.indexOf(ex)
            state = state.log(ex.id(), 8, 22.5, null, 5000)
            spans += (state.restUntil - 5000).coerceAtLeast(0L) / 1000
        }
        assertEquals(example["execution_indices"]!!.jsonArray.map { it.jsonPrimitive.int }, order)
        assertEquals(listOf(0L, 30L, 0L, 30L, 15L, 60L, 15L, 0L), spans)
        assertNull(state.next())
        assertEquals(8, state.visibleSets().map { it.id() }.toSet().size)
        assertEquals(4, state.visibleSets().count { it.flag("is_warmup") })
        assertEquals(5L, state.visibleSets()[0].getValue("prescription").jsonObject.long("version"))
    }

    @Test fun checkpointRetainsIdsAndGuardedRowsAfterLostReplies() {
        val start = journal()
        val started = acknowledge(start, start.operations.single(), session())
        val created = started.log(started.next()!!.id(), 8, 25.0, 7.0, 4500)
        val saved = Json.decodeFromString<LiftJournal>(Json.encodeToString(LiftJournal.serializer(), created))
        val intent = saved.operations.single()
        val remote = JsonObject(intent.body + buildJsonObject {
            put("user_id", scope.account); put("session_id", "session"); put("updated_at", 10)
        })
        val cached = saved.observed(listOf(remote))
        assertEquals(listOf(intent), cached.operations)
        assertEquals(1, cached.visibleSets().size)
        val ack = buildJsonObject { put("set", remote); put("session", session(status = "in_progress")); put("deduped", true) }
        val wrong = JsonObject(ack + ("session" to session(attempt = 1)))
        assertFails { acknowledge(cached, intent, wrong) }
        val logged = acknowledge(cached, intent, ack)
        assertTrue(logged.operations.isEmpty())
        assertEquals(1, logged.visibleSets().size)
        val corrected = logged.correct(remote, buildJsonObject { put("reps", 6) })
        val op = corrected.operations.single()
        assertEquals(10L, op.body.long("expected_updated_at"))
        val current = JsonObject(remote + buildJsonObject { put("updated_at", 11); put("reps", 6) })
        fun fresh(row: JsonObject, sess: JsonObject = session()) = buildJsonObject {
            put("sets", JsonArray(listOf(row))); put("sessions", JsonArray(listOf(sess)))
        }
        assertNull(verifyCommitted(corrected, op, fresh(remote)))
        assertNull(verifyCommitted(corrected, op, fresh(current, session(attempt = 1))))
        assertEquals(current, verifyCommitted(corrected, op, fresh(current)))
        assertEquals(current, acknowledge(corrected, op, current).rows[intent.id])
    }

    @Test fun neverStartsFromUnknownOrSiblingAttempts() {
        assertFails { journal(certified = false) }
        assertFails { journal(scope.copy(slot = 1)) }
        assertFails { journal(scope.copy(slot = 1), session(slot = 2)) }
        assertFails { journal(observed = session(status = "discarded")) }
        assertFails { journal(observed = JsonObject(session() - "attempt")) }
        val first = journal(scope.copy(slot = 1), session(slot = 1, attempt = 3))
        assertEquals(3, first.operations.single().body.long("expected_attempt")?.toInt())
        assertFails { acknowledge(first, first.operations.single(), session()) }
    }

    @Test fun terminalFeedbackIsGuardedAndSurvivesRestart() {
        val start = journal()
        val state = acknowledge(start, start.operations.single(), session())
        val finishing = state.finish("Challenging", 7, true)
        val op = finishing.operations.single()
        assertTrue(finishing.closing)
        assertFails { finishing.log(finishing.next()!!.id(), 10, 0.0, null, 123L) }
        assertEquals(JsonNull, op.body["expected_feedback"]!!.jsonObject["notes"])
        val result = JsonObject(session(status = "completed") + buildJsonObject {
            put("notes", "Challenging"); put("perceived_fatigue", 7)
        })
        assertEquals(result, verifyCommitted(finishing, op, buildJsonObject { put("sessions", JsonArray(listOf(result))) }))
        assertTrue(acknowledge(finishing, op, result).finished)
    }
}
