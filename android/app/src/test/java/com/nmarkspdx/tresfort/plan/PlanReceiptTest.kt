package com.nmarkspdx.tresfort.plan

import kotlin.test.*
import kotlinx.serialization.json.*

class PlanReceiptTest {
    @Test fun copyKeepsItsAccountPlanAndDate() {
        val request = planWrite("POST","/api/workouts",buildJsonObject {
            put("expected_plan_id","plan-a");put("one_time_date","2026-11-30");put("id","copy-a")
        })
        val receipt = buildJsonObject { put("plan_id","plan-a");put("one_time_date","2026-11-30");put("id","copy-a") }
        validatePlanReceipt(request,receipt)
        assertFails { validatePlanReceipt(request,JsonObject(receipt + ("plan_id" to JsonPrimitive("plan-b")))) }
    }
    @Test fun additionalSessionCannotAcknowledgePrimaryAssignment() {
        val request = planWrite("PUT","/api/calendar/2026-11-30",buildJsonObject { put("workout_id","copy-a") })
        val wrong = buildJsonObject {
            put("ok",true)
            putJsonObject("session"){put("date","2026-11-30");put("workout_id","copy-a");put("slot",1)}
        }
        assertFails { validatePlanReceipt(request,wrong) }
    }
}
