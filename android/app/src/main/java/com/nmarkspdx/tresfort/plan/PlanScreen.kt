package com.nmarkspdx.tresfort.plan

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.nmarkspdx.tresfort.core.CalendarDay
import com.nmarkspdx.tresfort.core.PlanRules
import com.nmarkspdx.tresfort.core.projectCalendar
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.lifting.createAdditionalLift
import com.nmarkspdx.tresfort.lifting.confirmAdditionalLift
import java.time.LocalDate
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

private fun JsonObject.embedded(key: String): JsonObject? = when (val value = get(key)) {
    is JsonObject -> value
    is JsonPrimitive -> value.contentOrNull?.let { Json.parseToJsonElement(it) as? JsonObject }
    else -> null
}

private fun attempt(state: JsonObject, date: String): Int = state.rows("sessions")
    .firstOrNull { it.txt("date") == date && (it.txt("slot")?.toIntOrNull() ?: 0) == 0 }
    ?.txt("attempt")?.toIntOrNull() ?: 0

private fun dayForEditing(plan: JsonObject, state: JsonObject, day: LocalDate?, today: LocalDate): CalendarDay? {
    if (day == null) return null
    val ids = plan.rows("workouts").filter { it.txt("archived_at") == null }.mapNotNull { it.txt("id") }.toSet()
    val schedule = plan["schedule"] as? JsonObject ?: JsonObject(emptyMap())
    val program = plan.embedded("meta")?.get("program") as? JsonObject
    val cell = projectCalendar(day, day, today, schedule, program, ids, state.rows("sessions"),
        plan.rows("trips"), emptyList(), emptyList()).firstOrNull() ?: return null
    // A concrete, unpinned planned session still follows the effective primary.
    if (cell.workoutId == null && cell.status == "planned" && !cell.suppressed) {
        val effective = PlanRules.main(PlanRules.weekOn(schedule, program, day), PlanRules.weekday(day))
        return cell.copy(workoutId = effective?.takeIf(ids::contains))
    }
    return cell
}

/** The saved request and its UUID survive a lost response or process death.
 * Resume uses the version and attempts that the member originally reviewed. */
@Composable
fun PlanScreen(accountId: String, state: JsonObject, access: MemberAccess, refresh: suspend () -> JsonObject) {
    val context = LocalContext.current
    val prefs = remember(accountId) { context.getSharedPreferences("plan_edits_" + accountId, Context.MODE_PRIVATE) }
    val scope = rememberCoroutineScope()
    var pending by remember(accountId) { mutableStateOf(prefs.getString("operation", null)) }
    var busy by remember(accountId) { mutableStateOf(false) }
    var message by remember(accountId) { mutableStateOf("") }
    val plan = state["plan"] as? JsonObject
    val version = plan?.txt("version")?.toIntOrNull()
    val planId = plan?.txt("id")
    var reviewed by remember(accountId) { mutableStateOf(false) }
    var date by rememberSaveable(accountId) { mutableStateOf(LocalDate.now().toString()) }
    var toDate by rememberSaveable(accountId) { mutableStateOf(LocalDate.now().plusDays(1).toString()) }
    fun persist(batch: JsonObject, requests: List<JsonObject>) {
        val next = if (requests.isEmpty()) null else JsonObject(batch + ("requests" to JsonArray(requests))).toString()
        check(prefs.edit().putString("operation", next).commit())
        pending = next
    }
    fun perform(title: String, requests: List<JsonObject>, retry: Boolean = false) {
        if (busy || (!retry && pending != null)) return
        val batch = if (retry) Json.parseToJsonElement(pending!!).jsonObject else buildJsonObject {
            put("title", title)
            put("plan_id", planId)
            put("requests", JsonArray(requests))
        }
        if (!prefs.edit().putString("operation", batch.toString()).commit()) { message = "Couldn’t save this change on your phone."; return }
        pending = batch.toString()
        reviewed = false
        busy = true
        scope.launch {
            try {
                val remaining = batch.rows("requests").toMutableList()
                while (remaining.isNotEmpty()) {
                    val op = remaining.first()
                    val body = op["body"]!!.jsonObject
                    val path = op.txt("path")!!
                    val expectedPlan = batch.txt("plan_id") ?: planId
                    val result = if (path == "/api/sessions") {
                        val onDate = LocalDate.parse(body.txt("date"))
                        val workoutId = requireNotNull(body.txt("workout_id"))
                        val receipt = withContext(Dispatchers.IO) {
                            createAdditionalLift(context, accountId, onDate, requireNotNull(expectedPlan), workoutId,
                                { method, url, data -> access.request(method, url, data).jsonObject }, body.txt("id"))
                        }
                        val observed = refresh().rows("sessions").first { it.txt("id") == receipt.txt("id") }
                        validatePlanReceipt(op, observed, accountId, expectedPlan)
                        check(confirmAdditionalLift(context, accountId, onDate, workoutId, receipt, observed))
                        receipt
                    } else access.request(op.txt("method")!!, path, body)
                    validatePlanReceipt(op, result, accountId, expectedPlan)
                    remaining.removeAt(0)
                    persist(batch, remaining)
                }
                message = "Saved."
                refresh()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                message = if (pending == null) "Saved. Refresh to see the change." else "Couldn’t confirm the change. Refresh to review your plan."
            } finally { busy = false }
        }
    }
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
                            val batch = Json.parseToJsonElement(requireNotNull(pending)).jsonObject
                            val remaining = reconcilePlanBatch(batch, refresh(), accountId)
                            persist(batch, remaining)
                            reviewed = remaining.isNotEmpty()
                            message = if (remaining.isEmpty()) "Your plan confirms the change."
                                else "The change is still pending. Retry it, or keep the current plan and choose a new change."
                        } catch (e: CancellationException) { throw e } catch (_: Exception) { message = "Refresh failed. Your change is still pending." }
                        finally { busy = false }
                    }
                }) { Text("Refresh and review") }
            }
            if (reviewed) TextButton(enabled = !busy, onClick = {
                val batch = Json.parseToJsonElement(requireNotNull(pending)).jsonObject
                if (prefs.edit().remove("operation").commit()) {
                    pending = null
                    reviewed = false
                    val last = batch.rows("requests").lastOrNull()
                    val path = last?.txt("path")
                    if (last != null && last.txt("method") == "PUT" && path?.startsWith("/api/calendar/") == true) {
                        date = path.substringAfterLast('/')
                        selection = last.getValue("body").jsonObject.txt("workout_id")
                    }
                    message = "Review the current plan before making another change."
                }
            }) { Text("Keep current plan") }
            return@Column
        }
        if (plan == null || planId == null || version == null) {
            Text("Create a training plan to add workouts and schedule your week.")
            Button(enabled = !busy, onClick = { perform("Create plan", listOf(planWrite("PUT", "/api/plan/active", buildJsonObject { put("name", "My training") }))) }) { Text("Create my plan") }
            return@Column
        }
        Row {
            listOf("Schedule", "Workouts").forEach { item ->
                if (item == tab) FilledTonalButton(onClick = {}) { Text(item) }
                else TextButton(onClick = { tab = item; selection = null }) { Text(item) }
            }
        }
        if (tab == "Schedule") {
            val day = runCatching { LocalDate.parse(date) }.getOrNull()
            val validDestination = runCatching { LocalDate.parse(toDate) }.getOrNull()
            val today = LocalDate.now()
            val origin = remember(plan,state,day,today) { dayForEditing(plan,state,day,today) }
            val destination = remember(plan,state,validDestination,today) { dayForEditing(plan,state,validDestination,today) }
            val choices = library + workouts.filter { it.txt("one_time_date") == date && it.txt("archived_at") == null }
            val workout = choices.firstOrNull { it.txt("id") == selection } ?:
                choices.firstOrNull { it.txt("id") == origin?.workoutId } ?: choices.firstOrNull()
            val reusable = workout != null && workout.txt("one_time_date") == null
            val id = workout?.txt("id")
            val schedule = plan["schedule"] as? JsonObject ?: plan.embedded("meta")?.get("schedule") as? JsonObject
            OutlinedTextField(date, {date = it; selection = null}, label = { Text("Date (YYYY-MM-DD)") }, singleLine = true)
            origin?.let { cell ->
                val rows = listOfNotNull(cell.workoutId) + cell.additional.mapNotNull { it.txt("workout_id") } + cell.pendingExtras
                val names = rows.mapNotNull { w -> workouts.find { it.txt("id") == w }?.txt("name") }
                Text(if (names.isEmpty()) "On this date · " + cell.status else "On this date · " + names.joinToString(", "))
            }
            WorkoutPicker(choices, workout) { selection = it }
            val enabled = day != null && id != null && !busy
            val modifiable = origin?.status !in setOf("in_progress","completed") && origin?.primary?.txt("kind") != "freestyle"
            Row {
                TextButton(enabled = enabled && modifiable, onClick = {
                    perform("Assign workout", listOf(planWrite("PUT", "/api/calendar/$date", buildJsonObject { put("workout_id", id); put("expected_attempt", attempt(state,date)) })))
                }) { Text("Assign to date") }
                TextButton(enabled = day != null && !busy && modifiable, onClick = {
                    perform("Rest on $date", listOf(planWrite("PUT", "/api/calendar/$date", buildJsonObject { put("workout_id", JsonNull); put("expected_attempt", attempt(state,date)) })))
                }) { Text("Make rest day") }
            }
            TextButton(enabled = enabled, onClick = {
                perform("Add workout on $date", listOf(planWrite("POST", "/api/sessions", buildJsonObject {
                    put("id", UUID.randomUUID().toString()); put("date", date); put("workout_id", id)
                    put("additional", true); put("expected_attempt", 0); put("kind", "planned")
                })))
            }) { Text("Add another workout on this date") }
            TextButton(enabled = enabled && modifiable && reusable, onClick = {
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
            val canMove = day != null && day >= today && validDestination != null && validDestination >= today &&
                day != validDestination && origin != null && !origin.suppressed && origin.workoutId == id &&
                destination != null && !destination.suppressed && destination.workoutId == null &&
                destination.status !in setOf("in_progress","completed")
            TextButton(enabled = enabled && reusable && modifiable && canMove, onClick = {
                perform("Move to $toDate", listOf(planWrite("POST","/api/calendar/$date/move",buildJsonObject {
                    put("to_date",toDate); put("today",LocalDate.now().toString()); put("id",UUID.randomUUID().toString())
                    put("workout_id",id); put("expected_plan_id",planId); put("expected_version",version)
                    put("expected_from_attempt",attempt(state,date)); put("expected_to_attempt",attempt(state,toDate))
                })))
            }) { Text("Move selected workout") }
            HorizontalDivider()
            Text("Repeating week", style=MaterialTheme.typography.titleLarge)
            val week = schedule?.get("week") as? JsonObject ?: JsonObject(emptyMap())
            val extras = schedule?.get("extras") as? JsonObject ?: JsonObject(emptyMap())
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
                    TextButton(enabled = !busy && (rest || reusable), onClick = {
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
            if (weekday != null && reusable && id != null && week.txt(weekday) != id) {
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
                WorkoutEditor(selected, version, busy, loadCatalog = { access.request("GET", "/api/exercises").jsonArray.filterIsInstance<JsonObject>() }) { title,op -> perform(title,listOf(op)) }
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
