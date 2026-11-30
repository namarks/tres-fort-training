package com.nmarkspdx.tresfort.plan

import kotlinx.serialization.json.*

internal fun planWrite(method: String, path: String, body: JsonObject = buildJsonObject {}) = buildJsonObject {
    put("method", method)
    put("path", path)
    put("body", body)
}

internal fun JsonObject.txt(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.rows(key: String): List<JsonObject> =
    (get(key) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

private fun matchingCopy(body: JsonObject, copy: JsonObject) = copy.txt("id") == body.txt("id") &&
    copy.txt("plan_id") == body.txt("expected_plan_id") && copy.txt("one_time_date") == body.txt("one_time_date") &&
    copy.txt("name") == body.txt("name") && copy.txt("archived_at") == null

private fun primaryMatches(row: JsonObject, account: String, planId: String?, date: String,
                           workout: JsonElement?, expected: Long, moved: Boolean = false): Boolean {
    val status = if (workout == JsonNull) "skipped" else "planned"
    val attempt = row.txt("attempt")?.toLongOrNull() ?: return false
    return !row.txt("id").isNullOrBlank() && row.txt("user_id") == account && row.txt("plan_id") == planId &&
        row.txt("date") == date && row.txt("slot") in listOf(null, "0") && row.txt("kind") == "planned" &&
        workout != null && row["workout_id"] == workout && row.txt("status") == status &&
        if (moved) attempt == expected + 1 else attempt in expected..(expected + 1)
}

private fun additionalMatches(body: JsonObject, row: JsonObject, owner: String, planId: String?) =
    row.txt("id") == body.txt("id") && row.txt("user_id") == owner && row.txt("plan_id") == planId &&
        row.txt("date") == body.txt("date") && row.txt("workout_id") == body.txt("workout_id") &&
        (row.txt("slot")?.toIntOrNull() ?: 0) > 0 && row.txt("attempt") == "0" &&
        row.txt("kind") == "planned" && row.txt("status") in listOf("planned", "in_progress")

internal fun validatePlanReceipt(op: JsonObject, result: JsonElement, account: String, planId: String?) {
    val body = op.getValue("body").jsonObject
    val path = op.txt("path")!!
    when {
        path == "/api/plan/active" -> {
            val plan = result.jsonObject.getValue("plan").jsonObject
            require(!plan.txt("id").isNullOrBlank() && plan.txt("user_id") == account && plan.txt("status") == "active")
        }
        path == "/api/workouts" && body.txt("one_time_date") != null ->
            require(matchingCopy(body, result.jsonObject))
        path == "/api/sessions" -> require(additionalMatches(body, result.jsonObject, account, planId))
        op.txt("method") == "PUT" && path.startsWith("/api/calendar/") -> {
            val reply = result.jsonObject
            require(reply["ok"] == JsonPrimitive(true))
            require(primaryMatches(reply.getValue("session").jsonObject, account, planId, path.substringAfterLast('/'),
                body["workout_id"], body.txt("expected_attempt")!!.toLong()))
        }
        path.startsWith("/api/calendar/") && path.endsWith("/move") -> {
            val reply = result.jsonObject
            require(reply["ok"] == JsonPrimitive(true))
            require(primaryMatches(reply.getValue("from").jsonObject, account, planId, path.removeSuffix("/move").substringAfterLast('/'),
                JsonNull, body.txt("expected_from_attempt")!!.toLong(), moved = true))
            require(primaryMatches(reply.getValue("to").jsonObject, account, planId, body.txt("to_date")!!,
                body["workout_id"], body.txt("expected_to_attempt")!!.toLong(), moved = true))
        }
    }
}

/** A successful pull can settle the already-applied prefix of a batch after a lost reply.
 * Remaining operations keep their original IDs and reviewed attempts. */
internal fun reconcilePlanBatch(batch: JsonObject, fresh: JsonObject, owner: String): List<JsonObject> {
    val requests = batch.rows("requests")
    val plan = fresh["plan"] as? JsonObject ?: return requests
    if (plan.txt("user_id") != owner || (batch.txt("plan_id") != null && plan.txt("id") != batch.txt("plan_id"))) return requests
    val planId = plan.txt("id") ?: return requests
    return requests.dropWhile { op ->
        val body = op.getValue("body").jsonObject
        val path = op.txt("path")!!
        when {
            path in listOf("/api/plan/active", "/api/plan") -> plan.txt("status") == "active"
            path == "/api/workouts" && body.txt("one_time_date") != null ->
                plan.rows("workouts").any { matchingCopy(body, it) }
            path == "/api/sessions" -> fresh.rows("sessions").any { additionalMatches(body, it, owner, planId) }
            op.txt("method") == "PUT" && path.startsWith("/api/calendar/") -> fresh.rows("sessions").any {
                primaryMatches(it, owner, planId, path.substringAfterLast('/'), body["workout_id"],
                    body.txt("expected_attempt")!!.toLong())
            }
            else -> false
        }
    }
}
