package com.nmarkspdx.tresfort.plan

import kotlin.test.*
import kotlinx.serialization.json.*

class PlanReceiptTest {
    private val date = "2026-11-30"
    private val owner = "member"
    private val plan = "plan-a"
    private val copy = buildJsonObject {
        put("plan_id",plan); put("one_time_date",date); put("id","copy-a"); put("name","Monday")
    }
    private val createCopy = planWrite("POST","/api/workouts", buildJsonObject {
        put("expected_plan_id",plan); put("one_time_date",date); put("id","copy-a"); put("name","Monday")
    })
    private val assignCopy = planWrite("PUT","/api/calendar/$date",buildJsonObject {
        put("workout_id","copy-a"); put("expected_attempt",1)
    })
    private val rest = planWrite("PUT","/api/calendar/$date",buildJsonObject {
        put("workout_id",JsonNull); put("expected_attempt",1)
    })
    private fun session(workout: String?, status: String = if (workout == null) "skipped" else "planned") = buildJsonObject {
        put("id","session"); put("date",date); put("plan_id",plan); put("workout_id",workout)
        put("slot",0); put("attempt",2); put("kind","planned"); put("user_id",owner); put("status",status)
    }
    private fun receipt(row: JsonObject) = buildJsonObject { put("ok",true); put("session", row) }
    private fun batch(vararg ops: JsonObject) = buildJsonObject { put("plan_id", plan); put("requests", JsonArray(ops.toList())) }
    private fun state(vararg rows: JsonObject) = buildJsonObject {
        putJsonObject("plan") { put("id",plan); put("user_id",owner); put("workouts",JsonArray(listOf(copy))) }
        put("sessions", JsonArray(rows.toList()))
    }

    @Test fun copyKeepsExactPlanDateAndIdentity() {
        validatePlanReceipt(createCopy,copy,owner,plan)
        assertFails { validatePlanReceipt(createCopy,JsonObject(copy + ("plan_id" to JsonPrimitive("other"))),owner,plan) }
        assertFails { validatePlanReceipt(createCopy,JsonObject(copy + ("name" to JsonPrimitive("different"))),owner,plan) }
    }
    @Test fun assignmentNeedsTheReviewedPrimary() {
        val matching = session("copy-a")
        validatePlanReceipt(assignCopy, receipt(matching),owner,plan)
        listOf("slot" to JsonPrimitive(1), "user_id" to JsonPrimitive("other"),
            "plan_id" to JsonPrimitive("other"), "attempt" to JsonPrimitive(5)).forEach { wrong ->
            assertFails { validatePlanReceipt(assignCopy,receipt(JsonObject(matching + wrong)),owner,plan) }
        }
    }
    @Test fun restNeedsSkippedRowAndExplicitNullWorkout() {
        validatePlanReceipt(rest,receipt(session(null)),owner,plan)
        assertFails { validatePlanReceipt(rest,receipt(session(null,"planned")),owner,plan) }
        assertFails { validatePlanReceipt(rest,receipt(JsonObject(session(null) - "workout_id")),owner,plan) }
    }
    @Test fun refreshOnlyConsumesTheCommittedPrefixOfACopy() {
        val op = batch(createCopy,assignCopy)
        assertEquals(listOf(assignCopy), reconcilePlanBatch(op, state(session("previous")),owner))
        assertEquals(emptyList(), reconcilePlanBatch(op, state(session("copy-a")),owner))
        assertEquals(listOf(createCopy,assignCopy), reconcilePlanBatch(op, state(session("copy-a")),"other"))
    }
    @Test fun extraRequiresAnExactStableIdAndPositiveSlot() {
        val act = planWrite("POST", "/api/sessions",buildJsonObject { put("id","extra"); put("workout_id","copy-a"); put("date",date) })
        val row = JsonObject(session("copy-a") + mapOf("slot" to JsonPrimitive(2), "attempt" to JsonPrimitive(0), "id" to JsonPrimitive("extra")))
        validatePlanReceipt(act,row,owner,plan)
        assertTrue(reconcilePlanBatch(batch(act),state(row),owner).isEmpty())
        val sibling = JsonObject(row + ("id" to JsonPrimitive("other")))
        assertFails { validatePlanReceipt(act,sibling,owner,plan) }
        assertEquals(listOf(act),reconcilePlanBatch(batch(act), state(sibling),owner))
    }
}
