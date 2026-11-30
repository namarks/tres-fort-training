package com.nmarkspdx.tresfort.plan

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.nmarkspdx.tresfort.MemberAccess
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

internal fun JsonObject.txt(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.rows(key: String): List<JsonObject> =
    (get(key) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

private fun JsonObject.embedded(key: String): JsonObject? = when (val value = get(key)) {
    is JsonObject -> value
    is JsonPrimitive -> value.contentOrNull?.let { Json.parseToJsonElement(it) as? JsonObject }
    else -> null
}

internal fun planWrite(method: String, path: String, body: JsonObject = buildJsonObject {}) = buildJsonObject {
    put("method", method)
    put("path", path)
    put("body", body)
}

private fun attempt(state: JsonObject, date: String): Int = state.rows("sessions")
    .firstOrNull { it.txt("date") == date && (it.txt("slot")?.toIntOrNull() ?: 0) == 0 }
    ?.txt("attempt")?.toIntOrNull() ?: 0

/** The saved request and its UUID survive a lost response or process death.
 * Resume uses the version and attempts that the member originally reviewed. */
@Composable
fun PlanScreen(accountId: String, state: JsonObject, access: MemberAccess, refresh: suspend () -> Unit) {
    val context = LocalContext.current
    val prefs = remember(accountId) { context.getSharedPreferences("plan_edits_" + accountId, Context.MODE_PRIVATE) }
    val scope = rememberCoroutineScope()
    var pending by remember(accountId) { mutableStateOf(prefs.getString("operation", null)) }
    var busy by remember(accountId) { mutableStateOf(false) }
    var message by remember(accountId) { mutableStateOf("") }
    fun perform(title: String, requests: List<JsonObject>, retry: Boolean = false) {
        if (busy || (!retry && pending != null)) return
        val batch = if (retry) Json.parseToJsonElement(pending!!).jsonObject else buildJsonObject {
            put("title", title)
            put("requests", JsonArray(requests))
        }
        if (!prefs.edit().putString("operation", batch.toString()).commit()) { message = "Couldn’t save this change on your phone."; return }
        pending = batch.toString()
        busy = true
        scope.launch {
            try {
                val remaining = batch.rows("requests").toMutableList()
                while (remaining.isNotEmpty()) {
                    val op = remaining.first()
                    val body = op["body"]!!.jsonObject
                    val result = access.request(op.txt("method")!!, op.txt("path")!!, body)
                    validatePlanReceipt(op, result)
                    remaining.removeAt(0)
                    val next = if (remaining.isEmpty()) null else JsonObject(batch + ("requests" to JsonArray(remaining))).toString()
                    check(prefs.edit().putString("operation", next).commit())
                    pending = next
                }
                message = "Saved."
                refresh()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                message = if (pending == null) "Saved. Refresh to see the change." else "Couldn’t confirm the change. Refresh to review your plan."
            } finally { busy = false }
        }
    }
    val plan = state["plan"] as? JsonObject
    val version = plan?.txt("version")?.toIntOrNull()
    val planId = plan?.txt("id")
    val workouts = plan?.rows("workouts").orEmpty()
    val library = workouts.filter { it.txt("one_time_date") == null && it.txt("archived_at") == null }
    var selection by remember(accountId, planId) { mutableStateOf<String?>(null) }
    var tab by remember(accountId) { mutableStateOf("Schedule") }
    val selected = workouts.find { it.txt("id") == selection }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Plan", style = MaterialTheme.typography.headlineLarge)
        if (message.isNotEmpty()) Text(message)
        if (pending != null) {
            Text("Pending change · " + Json.parseToJsonElement(pending!!).jsonObject.txt("title"))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(enabled = !busy && Json.parseToJsonElement(pending!!).jsonObject.rows("requests").none { it.txt("path") == "/api/plan" }, onClick = { perform("", emptyList(), true) }) { Text("Retry") }
                TextButton(enabled = !busy, onClick = {
                    scope.launch {
                        busy = true
                        try {
                            refresh()
                            if (prefs.edit().remove("operation").commit()) { pending = null; message = "Review the refreshed plan before making another change." }
                        } catch (e: CancellationException) { throw e } catch (_: Exception) { message = "Refresh failed. Your change is still pending." }
                        finally { busy = false }
                    }
                }) { Text("Refresh and review") }
            }
            return@Column
        }
        if (plan == null || planId == null || version == null) {
            Text("Create a training plan to add workouts and schedule your week.")
            Button(enabled = !busy, onClick = { perform("Create plan", listOf(planWrite("POST", "/api/plan", buildJsonObject { put("name", "My training") }))) }) { Text("Create my plan") }
            return@Column
        }
        Row {
            listOf("Schedule", "Workouts").forEach { item ->
                if (item == tab) FilledTonalButton(onClick = {}) { Text(item) }
                else TextButton(onClick = { tab = item; selection = null }) { Text(item) }
            }
        }
        if (tab == "Schedule") {
            var date by remember { mutableStateOf(LocalDate.now().toString()) }
            var toDate by remember { mutableStateOf(LocalDate.now().plusDays(1).toString()) }
            val day = runCatching { LocalDate.parse(date) }.getOrNull()
            val validDestination = runCatching { LocalDate.parse(toDate) }.getOrNull()
            val workout = library.firstOrNull { it.txt("id") == selection } ?: library.firstOrNull()
            val id = workout?.txt("id")
            val scheduledExtras = (plan.embedded("meta")?.get("schedule") as? JsonObject)?.get("extras") as? JsonObject
            OutlinedTextField(date, {date = it}, label = { Text("Date (YYYY-MM-DD)") }, singleLine = true)
            WorkoutPicker(library, workout) { selection = it }
            val enabled = day != null && id != null && !busy
            Row {
                TextButton(enabled = enabled, onClick = {
                    perform("Assign workout", listOf(planWrite("PUT", "/api/calendar/$date", buildJsonObject { put("workout_id", id); put("expected_attempt", attempt(state,date)) })))
                }) { Text("Assign to date") }
                TextButton(enabled = day != null && !busy, onClick = {
                    perform("Rest on $date", listOf(planWrite("PUT", "/api/calendar/$date", buildJsonObject { put("workout_id", JsonNull); put("expected_attempt", attempt(state,date)) })))
                }) { Text("Make rest day") }
            }
            TextButton(enabled = enabled, onClick = {
                val copyId = UUID.randomUUID().toString()
                perform("Copy for $date", listOf(
                    planWrite("POST","/api/workouts", buildJsonObject {
                        put("name", workout!!.txt("name")!!); put("copy_from",id); put("one_time_date",date)
                        put("id", copyId); put("expected_plan_id",planId); put("expected_version",version)
                    }),
                    planWrite("PUT","/api/calendar/$date",buildJsonObject { put("workout_id",copyId); put("expected_attempt",attempt(state,date)) })
                ))
            }) { Text("Make a copy for this date only") }
            OutlinedTextField(toDate, {toDate=it}, label = { Text("Move to date (YYYY-MM-DD)") }, singleLine = true)
            TextButton(enabled = enabled && validDestination != null && validDestination != day, onClick = {
                perform("Move to $toDate", listOf(planWrite("POST","/api/calendar/$date/move",buildJsonObject {
                    put("to_date",toDate); put("today",LocalDate.now().toString()); put("id",UUID.randomUUID().toString())
                    put("workout_id",id); put("expected_plan_id",planId); put("expected_version",version)
                    put("expected_from_attempt",attempt(state,date)); put("expected_to_attempt",attempt(state,toDate))
                })))
            }) { Text("Move selected workout") }
            HorizontalDivider()
            Text("Repeating week", style=MaterialTheme.typography.titleLarge)
            val schedule = plan.embedded("meta")?.get("schedule") as? JsonObject
            val week = schedule?.get("week") as? JsonObject ?: JsonObject(emptyMap())
            val extras = scheduledExtras ?: JsonObject(emptyMap())
            val weekdays = listOf("mon","tue","wed","thu","fri","sat","sun")
            val weekday = day?.let { weekdays[it.dayOfWeek.value-1] }
            weekdays.forEach { name ->
                val assigned = library.find { it.txt("id") == week.txt(name) }
                val extraIds = (extras[name] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                val titles = listOfNotNull(assigned?.txt("name")) + extraIds.mapNotNull { extraId -> library.find { it.txt("id") == extraId }?.txt("name") }
                Text(name.replaceFirstChar { it.uppercase() } + " · " + titles.joinToString(", ").ifEmpty { "Rest" })
            }
            if (weekday != null) Row {
                listOf(false,true).forEach { rest ->
                    TextButton(enabled = !busy && (rest || id != null), onClick = {
                        val changed = JsonObject(week + (weekday to if(rest) JsonNull else JsonPrimitive(id)))
                        perform("Update repeating $weekday", listOf(planWrite("PUT","/api/plan/schedule",buildJsonObject {
                            put("week", changed)
                            if (!rest && id != null) {
                                val prior = extras[weekday] as? JsonArray
                                if (prior != null && JsonPrimitive(id) in prior) {
                                    put("extras", JsonObject(extras + (weekday to JsonArray(prior - JsonPrimitive(id)))))
                                }
                            }
                            put("expected_plan_id", planId); put("expected_version", version)
                        })))
                    }) { Text(if(rest) "Rest every $weekday" else "Assign every $weekday") }
                }
            }
            if (weekday != null && id != null && week.txt(weekday) != id) {
                val dayExtras = (extras[weekday] as? JsonArray).orEmpty()
                val included = JsonPrimitive(id) in dayExtras
                TextButton(enabled = !busy && (included || dayExtras.size < 4), onClick = {
                    val updated = if (included) dayExtras.filterNot { it == JsonPrimitive(id) } else dayExtras + JsonPrimitive(id)
                    perform("Update additional workouts", listOf(planWrite("PUT", "/api/plan/schedule", buildJsonObject {
                        put("week", week); put("extras", JsonObject(extras + (weekday to JsonArray(updated))))
                        put("expected_plan_id",planId); put("expected_version",version)
                    })))
                }) { Text(if (included) "Remove from additional workouts" else "Add alongside every $weekday") }
            }
        } else {
            // A dated copy can be edited here without putting it into the reusable picker.
            val dateOnly = workouts.filter { it.txt("one_time_date") != null && it.txt("archived_at") == null }
            var name by remember { mutableStateOf("") }
            OutlinedTextField(name,{name=it},label={ Text("New workout name") }, singleLine=true)
            TextButton(enabled=!busy && name.isNotBlank(), onClick={
                perform("Create workout",listOf(planWrite("POST","/api/workouts",buildJsonObject { put("name",name.trim());put("expected_plan_id",planId);put("expected_version",version) })))
            }) { Text("Create workout") }
            WorkoutPicker(library,selected?.takeIf { it.txt("one_time_date") == null }) { selection=it }
            if (dateOnly.isNotEmpty()) {
                Text("Date-specific copies",style=MaterialTheme.typography.titleMedium)
                WorkoutPicker(dateOnly,selected?.takeIf {it.txt("one_time_date")!=null}) { selection=it }
            }
            if (selected != null) key(selected.txt("id"),version) {
                WorkoutEditor(selected,version,busy) { title,op -> perform(title,listOf(op)) }
            }
        }
    }
}

@Composable
private fun WorkoutPicker(items:List<JsonObject>,selected:JsonObject?, choose:(String)->Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(enabled=items.isNotEmpty(),onClick={open=true}) { Text(selected?.txt("name") ?: "Choose workout") }
        DropdownMenu(open,{open=false}) {
            items.forEach { row ->
                DropdownMenuItem(text={Text(listOfNotNull(row.txt("name"),row.txt("one_time_date")).joinToString(" · "))},onClick={row.txt("id")?.let(choose);open=false})
            }
        }
    }
}

/** Only advance a multi-step date edit after the server confirms its exact copy and assignment. */
internal fun validatePlanReceipt(operation: JsonObject, result: JsonElement) {
    val body = operation["body"]!!.jsonObject
    val path = operation.txt("path")!!
    if (path == "/api/workouts" && body.txt("one_time_date") != null) {
        val row = result.jsonObject
        require(row.txt("id") == body.txt("id") && row.txt("one_time_date") == body.txt("one_time_date")
            && row.txt("plan_id") == body.txt("expected_plan_id"))
    } else if (operation.txt("method") == "PUT" && path.startsWith("/api/calendar/")) {
        val reply = result.jsonObject
        val session = reply["session"]!!.jsonObject
        require(reply.txt("ok") == "true" && session.txt("date") == path.substringAfterLast('/')
            && session.txt("slot") in listOf(null, "0") && session.txt("workout_id") == body.txt("workout_id"))
    }
}
