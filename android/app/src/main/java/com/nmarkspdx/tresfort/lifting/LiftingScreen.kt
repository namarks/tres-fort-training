package com.nmarkspdx.tresfort.lifting

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

@Composable
fun LiftingScreen(accountId: String, date: LocalDate, slot: Int, planId: String, planVersion: Int,
                  workout: JsonObject?, session: JsonObject?, sets: List<JsonObject>, certified: Boolean,
                  request: LiftRequest, refresh: suspend () -> Unit, onBack: () -> Unit,
                  plan: JsonObject? = null, observedAt: Long = 0L) {
    val context = LocalContext.current
    val scope = remember(accountId, date, slot) { LiftScope(accountId, date.toString(), slot) }
    val store = remember(scope) { LiftStore(context, scope) }
    val initial = remember(store) { runCatching { store.read() } }
    var entry by remember(store) { mutableStateOf(initial.getOrNull()) }
    var problem by remember(store) { mutableStateOf(initial.exceptionOrNull()?.let { "The saved workout could not be read." }) }
    var mountedIdentity by remember(store) { mutableStateOf<String?>(null) }
    var swapping by remember(store) { mutableStateOf(false) }
    var syncing by remember(store) { mutableStateOf(false) }
    var confirm by remember(store) { mutableStateOf(false) }
    val wake = remember(store) { Channel<Unit>(Channel.CONFLATED) }
    val net by rememberUpdatedState(request)
    val reload by rememberUpdatedState(refresh)
    val tasks = rememberCoroutineScope()
    DisposableEffect(store) {
        val unsubscribe = store.watch { runCatching { store.read() }.onSuccess { entry = it }
            .onFailure { problem = "Could not open the saved workout." } }
        onDispose { unsubscribe(); wake.close() }
    }
    LaunchedEffect(store) {
        wake.trySend(Unit)
        for (signal in wake) {
            val saved = entry ?: continue
            if (saved.operations.isEmpty()) continue
            syncing = true
            try {
                store.drain(saved.identity, net)
                problem = null
                entry = store.read()
                reload()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { problem = e.localizedMessage ?: "Could not sync. Changes are saved on this device." }
            finally { syncing = false }
        }
    }
    // A full certified pull may refresh the same attempt's presentation. It cannot drain the outbox.
    LaunchedEffect(store, certified, session, sets, observedAt, entry?.sessionId) {
        val saved = entry ?: return@LaunchedEffect
        if (certified && session != null && saved.accepts(session) && saved.sessionId == session.id()) {
            runCatching { store.edit(saved.identity) {
                val merged = it.observed(sets, observedAt)
                if ((session.long("updated_at") ?: -1) >= (it.session?.long("updated_at") ?: -1)) merged.copy(session = session) else merged
            } }.onSuccess { entry = it }.onFailure { problem = it.localizedMessage }
        }
    }
    fun edit(enqueue: Boolean = true, change: (LiftJournal) -> LiftJournal) {
        val saved = entry ?: return
        try {
            val latest = store.edit(saved.identity, change)
            entry = latest
            if (latest.restUntil != saved.restUntil) showRest(context, scope, latest.restUntil)
            if (enqueue) wake.trySend(Unit)
        } catch (e: Exception) { problem = e.localizedMessage ?: "Could not save the change." }
    }
    val saved = entry
    val mismatch = saved != null && (planId != saved.planId || !certified || workout != saved.workout ||
        session == null && (saved.scope.slot != 0 || saved.sessionId != null && mountedIdentity != saved.identity) ||
        session != null && !saved.pendingRestart(session) && (!scope.owns(session) || session.string("plan_id") != saved.planId || session.string("kind") == "freestyle" || session.long("attempt") != saved.attempt ||
            (saved.sessionId != null && session.string("id") != saved.sessionId) ||
            session.string("workout_id")?.let { it != saved.workout.id() } == true ||
            session.string("status") !in setOf("planned", "in_progress")))
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TextButton(onClick = onBack) { Text("Back") }
        Text((saved?.workout ?: workout)?.string("name") ?: "Workout", style = MaterialTheme.typography.headlineMedium)
        if (problem != null) Text(problem!!, color = MaterialTheme.colorScheme.error)
        if (saved == null) {
            var restartDialog by rememberSaveable { mutableStateOf(false) }
            fun start(restart: Boolean) {
                try {
                    entry = store.start(LiftJournal.start(scope, planId, planVersion, requireNotNull(workout), session, sets, certified, restart, plan))
                    mountedIdentity = entry?.identity
                    wake.trySend(Unit); problem = null
                } catch (e: Exception) { problem = "This workout cannot start from the current plan. Refresh and try again." }
            }
            if (!certified) Text("Sync your plan before starting this workout.")
            val discarded = session?.string("status") == "discarded"
            Button(enabled = initial.isSuccess && workout != null && certified &&
                session?.string("status") !in setOf("completed", "skipped"), onClick = {
                if (discarded) restartDialog = true else start(false)
            }) { Text(when { discarded -> "Restart workout"; session?.string("status") == "in_progress" -> "Resume workout"; else -> "Start workout" }) }
            if (restartDialog) AlertDialog(onDismissRequest = { restartDialog = false }, title = { Text("Start a new attempt?") },
                text = { Text("Your discarded sets stay out of this workout.") },
                confirmButton = { TextButton(onClick = { restartDialog = false; start(true) }) { Text("Restart workout") } },
                dismissButton = { TextButton(onClick = { restartDialog = false }) { Text("Cancel") } })
            return@Column
        }
        if (saved.finished) {
            Text(if (saved.session?.string("status") == "discarded") "Workout discarded" else "Workout completed", style = MaterialTheme.typography.titleLarge)
            Button(onClick = { store.forget(saved.identity); onBack() }) { Text("Done") }
            return@Column
        }
        val pending = saved.operations.size
        if (pending > 0) {
            Text(if (syncing) "Syncing…" else "$pending pending ${if (pending == 1) "change" else "changes"} saved on this device")
            if (!syncing) OutlinedButton(onClick = { wake.trySend(Unit) }) { Text("Retry sync") }
        }
        if (mismatch) {
            Text("The current plan or session needs verification. Your saved workout is still on this device.")
            OutlinedButton(onClick = { tasks.launch {
                try { reload() } catch (e: CancellationException) { throw e } catch (e: Exception) { problem = e.localizedMessage }
            } }) { Text("Refresh workout") }
        }
        if (swapping) Text("Swapping exercise…")
        if (!saved.closing && !mismatch && !swapping) {
            RunnerControls(saved, edit = { queue, change -> edit(queue, change) }, swap = { id, replacement ->
                swapping = true
                tasks.launch {
                    syncing = true
                    try {
                        val current = requireNotNull(store.read())
                        check(current.identity == saved.identity && current.next()?.id() == id && current.operations.isEmpty())
                        val body = buildJsonObject {
                            put("to_exercise", replacement); put("expected_attempt", current.attempt)
                            put("expected_version", current.version); put("expected_revision", current.swaps()?.long("revision") ?: 0)
                        }
                        val result = net("POST", "/api/sessions/${requireNotNull(current.sessionId)}/exercises/$id/swap", body)
                        check(current.accepts(result))
                        entry = store.edit(current.identity) {
                            if ((result.long("updated_at") ?: -1) >= (it.session?.long("updated_at") ?: -1)) it.copy(session = result) else it
                        }
                        problem = null; reload()
                    } catch (e: CancellationException) { throw e }
                    catch (e: Exception) { problem = "Swap could not be confirmed. Refresh before trying again." }
                    finally { syncing = false; swapping = false }
                }
            }, canSwap = !syncing && pending == 0)
        }
        val discarding = saved.operations.any { it.action == "discard" }
        if (saved.closing) Text(if (discarding) "Discard saved on this device. Waiting for sync." else "Finish saved on this device. The workout will show as completed after sync.")
        if (!mismatch && !discarding && !swapping) {
            var discardDialog by rememberSaveable(saved.identity) { mutableStateOf(false) }
            TextButton(onClick = { discardDialog = true }) { Text("Discard workout") }
            if (discardDialog) AlertDialog(onDismissRequest = { discardDialog = false }, title = { Text("Discard this workout?") },
                text = { Text("All sets for this workout attempt will be removed from your history.") },
                confirmButton = { TextButton(onClick = { discardDialog = false; edit(true) { it.discard() } }) { Text("Discard workout") } },
                dismissButton = { TextButton(onClick = { discardDialog = false }) { Text("Keep workout") } })
        }
        if (!syncing && (mismatch || problem != null)) {
            TextButton(onClick = { confirm = true }) { Text("Remove local workout draft") }
        }
        if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text("Remove this local draft?") },
            text = { Text("Any unsynced changes for this workout will be lost. Sets already received by Très Fort stay in your history.") },
            confirmButton = { TextButton(onClick = {
                store.forget(saved.identity); showRest(context, scope, 0); confirm = false; onBack()
            }) { Text("Remove draft") } }, dismissButton = { TextButton(onClick = { confirm = false }) { Text("Keep draft") } })
    }
}

private typealias EditLift = (Boolean, (LiftJournal) -> LiftJournal) -> Unit

@Composable
private fun RunnerControls(saved: LiftJournal, edit: EditLift, swap: (String, String) -> Unit, canSwap: Boolean) {
    val ex = saved.next()?.let(saved::effective)
    val now = remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(saved.restUntil, saved.timedUntil) {
        now.longValue = System.currentTimeMillis()
        while (now.longValue < maxOf(saved.restUntil, saved.timedUntil)) {
            delay(500); now.longValue = System.currentTimeMillis()
        }
    }
    val context = LocalContext.current
    var notificationRequested by rememberSaveable { mutableStateOf(false) }
    val latest by rememberUpdatedState(saved)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) showRest(context, latest.scope, latest.restUntil)
    }
    fun draft(key: String, value: String) = edit(false) { it.draft(key, value) }
    if (saved.restUntil > now.longValue) {
        val seconds = (saved.restUntil - now.longValue + 999) / 1000
        Text("Rest · ${seconds}s", style = MaterialTheme.typography.titleLarge)
        TextButton(onClick = { edit(false) { it.copy(restUntil = 0) } }) { Text("End rest") }
    }
    if (ex != null) key(ex.id(), ex.string("exercise_id")) {
        val name = ex.string("exercise_name") ?: "Exercise"
        val group = ex.string("group_id")
        Text(if (group != null) "Round ${saved.count(ex) + 1} of ${ex.long("target_sets")}"
             else "Set ${saved.count(ex) + 1} of ${ex.long("target_sets")}")
        Text(name, style = MaterialTheme.typography.titleLarge)
        if (ex.flag("is_warmup")) Text("Prescribed warm-up")
        ex.string("cues")?.takeIf(String::isNotBlank)?.let { Text(it) }
        val prefix = ex.id() + "/" + ex.string("exercise_id")
        val timed = ex.timed()
        val amount = saved.drafts["$prefix/amount"] ?: (ex.long("target_duration_s") ?: ex.long("target_reps") ?: 1).toString()
        val target = saved.drafts["$prefix/weight"] ?: (ex.number("target_weight") ?: 0.0).toString()
        val effort = saved.drafts["$prefix/rpe"].orEmpty()
        val amountLabel = if (timed) "Duration (seconds)" else if (ex.string("exercise_laterality") == "unilateral") "Reps per side" else "Reps"
        OutlinedTextField(value = amount, onValueChange = { draft("$prefix/amount", it) }, singleLine = true,
            label = { Text(amountLabel) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
        if (!timed && ex.long("target_reps_max")?.let { it != ex.long("target_reps") } == true) {
            Text("Target ${ex.long("target_reps")}–${ex.long("target_reps_max")} reps")
        }
        if (ex.string("exercise_modality") != "cardio") {
            val unit = ex.string("target_weight_unit") ?: "lb"
            val perHand = if (ex.string("exercise_load_mode") == "per_hand") " per hand" else ""
            OutlinedTextField(value = target, onValueChange = { draft("$prefix/weight", it) }, singleLine = true,
                label = { Text("Weight$perHand ($unit)") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        }
        OutlinedTextField(value = effort, onValueChange = { draft("$prefix/rpe", it) }, singleLine = true,
            label = { Text("Set effort (1–10, optional)") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
        val amountValue = amount.toIntOrNull()
        val weight = target.toDoubleOrNull()
        val rpe = effort.toDoubleOrNull()
        val valid = amountValue != null && amountValue > 0 && weight != null && weight.isFinite() &&
            (weight >= 0 || ex.string("exercise_modality") in setOf("bw", "timed")) &&
            (effort.isBlank() || rpe != null && rpe in 1.0..10.0)
        if (timed) {
            if (saved.timedUntil == 0L) OutlinedButton(enabled = amountValue != null && amountValue > 0, onClick = {
                edit(false) { it.copy(timedUntil = System.currentTimeMillis() + requireNotNull(amountValue) * 1000L) }
            }) { Text("Start timer") } else {
                val remaining = ((saved.timedUntil - now.longValue + 999) / 1000).coerceAtLeast(0)
                Text(if (remaining > 0) "Timer · ${remaining}s" else "Time complete")
            }
        }
        Button(enabled = valid, onClick = {
            if (!notificationRequested && Build.VERSION.SDK_INT >= 33 &&
                context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notificationRequested = true
                permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            edit(true) {
                check(it.count(ex) == saved.count(ex)) { "That set was already logged." }
                it.log(ex.id(), requireNotNull(amountValue), requireNotNull(weight), rpe, System.currentTimeMillis())
            }
        }) { Text("Log set") }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { edit(false) { it.copy(skipped = it.skipped + ex.id(), timedUntil = 0) } }) { Text("Skip exercise") }
            var showSwap by remember { mutableStateOf(false) }
            TextButton(enabled = canSwap, onClick = { showSwap = true }) { Text("Swap exercise") }
            if (showSwap) {
                var destination by rememberSaveable { mutableStateOf("") }
                AlertDialog(onDismissRequest = { showSwap = false }, title = { Text("Swap $name for this workout") },
                    text = { OutlinedTextField(value = destination, onValueChange = { destination = it },
                        singleLine = true, label = { Text("Replacement exercise name") }) },
                    confirmButton = { TextButton(enabled = destination.isNotBlank(), onClick = {
                        showSwap = false; swap(ex.id(), destination.trim())
                    }) { Text("Swap") } }, dismissButton = { TextButton(onClick = { showSwap = false }) { Text("Cancel") } })
            }
        }
    }
    if (saved.skipped.isNotEmpty()) TextButton(onClick = { edit(false) { it.copy(skipped = emptySet()) } }) {
        Text("Revisit skipped exercises")
    }
    var review by rememberSaveable(saved.identity) { mutableStateOf(false) }
    val visible = saved.visibleSets()
    if (visible.isNotEmpty()) {
        TextButton(onClick = { review = !review }) { Text(if (review) "Hide sets" else "Review ${visible.size} logged sets") }
        if (review) visible.asReversed().forEach { row ->
            key(row.id()) {
                val title = saved.slots.find { it.id() == row.string("template_exercise_id") }
                    ?.let(saved::effective)?.takeIf { it.string("exercise_id") == row.string("exercise_id") }
                    ?.string("exercise_name") ?: row.string("exercise_id") ?: "Set"
                Text("$title · ${row.renderSet()}")
                val canCorrect = saved.rows.containsKey(row.id()) &&
                    saved.operations.none { it.target == row.id() || it.id == row.id() }
                var editing by remember { mutableStateOf(false) }
                TextButton(enabled = canCorrect, onClick = { editing = true }) { Text(if (canCorrect) "Correct set" else "Awaiting sync") }
                if (editing) CorrectSetDialog(row, onClose = { editing = false }, save = { fields ->
                    editing = false; edit(true) { it.correct(row, fields) }
                })
            }
        }
    }
    var feedback by rememberSaveable(saved.identity) { mutableStateOf(false) }
    if (!feedback) {
        OutlinedButton(onClick = { feedback = true }) { Text("Finish workout") }
    } else {
        Text("Finish workout", style = MaterialTheme.typography.titleLarge)
        val notes = saved.drafts["notes"] ?: saved.session?.string("notes").orEmpty()
        val fatigue = saved.drafts["fatigue"] ?: saved.session?.string("perceived_fatigue").orEmpty()
        OutlinedTextField(value = notes, onValueChange = { draft("notes", it) }, label = { Text("Workout notes (optional)") })
        OutlinedTextField(value = fatigue, onValueChange = { draft("fatigue", it) }, label = { Text("Fatigue (1–10, optional)") },
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
        Button(enabled = fatigue.isBlank() || fatigue.toIntOrNull()?.let { it in 1..10 } == true,
            onClick = { edit(true) { it.finish(notes, fatigue.toIntOrNull(), "notes" in it.drafts || "fatigue" in it.drafts) } }) { Text("Save and finish") }
        TextButton(onClick = { feedback = false }) { Text("Keep training") }
    }
}

@Composable
private fun CorrectSetDialog(row: JsonObject, onClose: () -> Unit, save: (JsonObject) -> Unit) {
    val timed = row.flag("is_timed")
    val field = if (timed) "duration_s" else "reps"
    var amount by rememberSaveable { mutableStateOf(row.string(field).orEmpty()) }
    var weight by rememberSaveable { mutableStateOf(row.string("weight").orEmpty()) }
    var effort by rememberSaveable { mutableStateOf(row.string("rpe").orEmpty()) }
    var notes by rememberSaveable { mutableStateOf(row.string("notes").orEmpty()) }
    var removing by rememberSaveable { mutableStateOf(false) }
    AlertDialog(onDismissRequest = onClose, title = { Text(if (removing) "Remove logged set?" else "Correct logged set") },
        text = {
            if (removing) Text("The set will be removed from your workout history.") else Column {
                OutlinedTextField(value = amount, onValueChange = { amount = it }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    label = { Text(if (timed) "Seconds" else "Reps") })
                OutlinedTextField(value = weight, onValueChange = { weight = it }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    label = { Text("Weight (${row.string("weight_unit") ?: "lb"})") })
                OutlinedTextField(value = effort, onValueChange = { effort = it }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    label = { Text("Set effort (1–10, optional)") })
                OutlinedTextField(value = notes, onValueChange = { notes = it }, label = { Text("Set notes") })
                TextButton(onClick = { removing = true }) { Text("Remove set") }
            }
        }, confirmButton = {
            TextButton(enabled = removing || (amount.toIntOrNull() ?: 0) > 0 && weight.toDoubleOrNull()?.isFinite() == true &&
                (effort.isBlank() || effort.toDoubleOrNull()?.let { it in 1.0..10.0 } == true),
                onClick = { save(buildJsonObject {
                    if (removing) put("deleted", true) else {
                        put(field, amount.toInt()); put("weight", weight.toDouble()); put("rpe", effort.toDoubleOrNull())
                        put("notes", notes.takeIf { it.isNotBlank() })
                    }
                }) }) { Text(if (removing) "Remove" else "Save") }
        }, dismissButton = { TextButton(onClick = onClose) { Text("Cancel") } })
}
