package com.nmarkspdx.tresfort.lifting

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.*
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private fun stepWeight(current: Double, deltaSign: Int, unit: String, allowNegative: Boolean): Double {
    val step = when {
        unit == "kg" -> 2.5
        current in 0.0..<10.0 && deltaSign > 0 -> 1.0
        current in 0.0..10.0 && deltaSign < 0 -> 1.0
        else -> 5.0
    }
    val next = ((current + deltaSign * step) * 100.0).roundToInt() / 100.0
    return if (allowNegative) next else next.coerceAtLeast(0.0)
}

private fun formatCountdown(seconds: Long): String {
    val clamped = seconds.coerceAtLeast(0L)
    val mins = clamped / 60
    val secs = clamped % 60
    return if (mins > 0) "%d:%02d".format(mins, secs) else "${secs}s"
}

private fun targetInlineSummary(slot: JsonObject): String {
    val timed = slot.timed()
    val unit = slot.string("target_weight_unit") ?: "lb"
    val w = slot.number("target_weight")
    val loadPart = when {
        slot.string("exercise_modality") == "cardio" -> null
        w != null && w > 0 -> "${formatLoadNumber(w)} $unit"
        w != null && w < 0 -> "BW−${formatLoadNumber(-w)} $unit"
        else -> null
    }
    if (timed) {
        val dur = slot.long("target_duration_s")?.let(::formatSecondsShort)
        return listOfNotNull(dur, loadPart).joinToString(" × ")
    }
    val repsMin = slot.long("target_reps")
    val repsMax = slot.long("target_reps_max")?.takeIf { it != repsMin }
    val repsPart = when {
        repsMin != null && repsMax != null -> "$repsMin–$repsMax"
        repsMin != null -> repsMin.toString()
        else -> null
    }
    return when {
        repsPart != null && loadPart != null -> "$repsPart × $loadPart"
        repsPart != null -> "$repsPart reps"
        loadPart != null -> loadPart
        else -> ""
    }
}

private fun nextFooterSummary(slot: JsonObject): String {
    val name = slot.string("exercise_name") ?: "Exercise"
    val sets = slot.long("target_sets")
    val target = targetInlineSummary(slot)
    val detail = when {
        sets != null && slot.timed() && slot.long("target_duration_s") != null ->
            "$sets × ${formatSecondsShort(slot.long("target_duration_s")!!)}"
        sets != null && slot.long("target_reps") != null ->
            "$sets × ${slot.long("target_reps")}"
        target.isNotEmpty() -> target
        else -> null
    }
    return if (detail != null) "Next: $name · $detail" else "Next: $name"
}

@Composable
fun LiftingScreen(
    accountId: String,
    date: LocalDate,
    slot: Int,
    planId: String,
    planVersion: Int,
    workout: JsonObject?,
    session: JsonObject?,
    sets: List<JsonObject>,
    certified: Boolean,
    request: LiftRequest,
    refresh: suspend () -> Unit,
    onBack: () -> Unit,
    plan: JsonObject? = null,
    observedAt: Long = 0L,
    allSets: List<JsonObject> = sets,
    freestyle: Boolean = session?.string("kind") == "freestyle",
    loadExercises: (suspend () -> List<JsonObject>)? = null,
) {
    val context = LocalContext.current
    val colors = TresFortTheme.colors
    val scope = remember(accountId, date, slot) { LiftScope(accountId, date.toString(), slot) }
    val store = remember(scope) { LiftStore(context, scope) }
    val initial = remember(store) { runCatching { store.read() } }
    var entry by remember(store) { mutableStateOf(initial.getOrNull()) }
    var attemptedOpIds by remember(store) { mutableStateOf(runCatching { store.attemptedOpIds() }.getOrDefault(emptySet())) }
    var problem by remember(store) { mutableStateOf(initial.exceptionOrNull()?.let { "The saved workout could not be read." }) }
    var mountedIdentity by remember(store) { mutableStateOf<String?>(null) }
    var swapping by remember(store) { mutableStateOf(false) }
    var syncing by remember(store) { mutableStateOf(false) }
    var confirmRemoveDraft by remember(store) { mutableStateOf(false) }
    var showFinishSheet by rememberSaveable(scope.date, scope.slot) { mutableStateOf(false) }
    var showDiscardDialog by rememberSaveable(scope.date, scope.slot) { mutableStateOf(false) }
    var showFreestyleStartPicker by rememberSaveable(scope.date, scope.slot) { mutableStateOf(false) }
    val wake = remember(store) { Channel<Unit>(Channel.CONFLATED) }
    val net by rememberUpdatedState(request)
    val reload by rememberUpdatedState(refresh)
    val tasks = rememberCoroutineScope()

    DisposableEffect(store) {
        val unsubscribe = store.watch {
            runCatching { store.read() }
                .onSuccess {
                    entry = it
                    attemptedOpIds = runCatching { store.attemptedOpIds() }.getOrDefault(emptySet())
                }
                .onFailure { problem = "Could not open the saved workout." }
        }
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
                attemptedOpIds = store.attemptedOpIds()
                reload()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                attemptedOpIds = runCatching { store.attemptedOpIds() }.getOrDefault(emptySet())
                problem = e.localizedMessage ?: "Could not sync. Changes are saved on this device."
            } finally {
                syncing = false
            }
        }
    }

    // A full certified pull may refresh the same attempt's presentation. It cannot drain the outbox.
    LaunchedEffect(store, certified, session, sets, observedAt, entry?.sessionId) {
        val saved = entry ?: return@LaunchedEffect
        if (certified && session != null && saved.accepts(session) && saved.sessionId == session.id()) {
            runCatching {
                store.edit(saved.identity) {
                    val merged = it.observed(sets, observedAt)
                    if ((session.long("updated_at") ?: -1) >= (it.session?.long("updated_at") ?: -1)) {
                        merged.copy(session = session)
                    } else merged
                }
            }.onSuccess { entry = it }.onFailure { problem = it.localizedMessage }
        }
    }

    fun edit(enqueue: Boolean = true, change: (LiftJournal) -> LiftJournal) {
        val saved = entry ?: return
        try {
            val latest = store.edit(saved.identity, change)
            entry = latest
            attemptedOpIds = runCatching { store.attemptedOpIds() }.getOrDefault(emptySet())
            if (latest.restUntil != saved.restUntil) showRest(context, scope, latest.restUntil)
            if (enqueue) wake.trySend(Unit)
        } catch (e: Exception) {
            problem = e.localizedMessage ?: "Could not save the change."
        }
    }

    fun editPendingSet(setId: String, fields: JsonObject) {
        val saved = entry ?: return
        try {
            val latest = store.editPendingLog(saved.identity, setId, fields)
            entry = latest
            attemptedOpIds = runCatching { store.attemptedOpIds() }.getOrDefault(emptySet())
        } catch (e: Exception) {
            attemptedOpIds = runCatching { store.attemptedOpIds() }.getOrDefault(emptySet())
            problem = e.localizedMessage ?: "This set is syncing and cannot be changed yet."
        }
    }

    val saved = entry
    BackHandler(enabled = saved?.finished == true) {
        saved?.let { runCatching { store.forget(it.identity) } }
        onBack()
    }
    val mismatch = saved != null && isLiftStateMismatch(
        saved = saved,
        planId = planId,
        workout = workout,
        session = session,
        certified = certified,
        mountedIdentity = mountedIdentity,
        observedAt = observedAt,
    )
    val workoutTitle = (saved?.workout ?: workout)?.string("name")
        ?: if (freestyle || saved?.freestyle == true) "Freestyle" else "Workout"
    val canFinishTop = saved != null && !saved.finished && !saved.closing && !mismatch && !swapping

    Surface(modifier = Modifier.fillMaxSize(), color = colors.bg) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Look C Material top bar for the lifting runner: Close, workout title, Finish
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 56.dp)
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(
                    onClick = {
                        if (saved?.finished == true) runCatching { store.forget(saved.identity) }
                        onBack()
                    },
                    modifier = Modifier.size(48.dp),
                ) {
                    TrainingGlyph(
                        icon = TrainingIcon.CLOSE,
                        size = 20.dp,
                        tint = colors.text,
                        modifier = Modifier.semantics { contentDescription = "Back" },
                    )
                }
                Text(
                    text = workoutTitle,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(end = 8.dp).semantics { heading() },
                )
                if (canFinishTop) {
                    TextButton(onClick = { showFinishSheet = true }) {
                        Text("Finish", color = colors.accent, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    }
                }
            }

            if (syncing || swapping) {
                LinearProgressIndicator(
                    color = colors.signal,
                    trackColor = colors.surface2,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (saved != null && saved.finished) {
                WorkoutRecapView(
                    saved = saved,
                    date = date,
                    request = net,
                    onDone = {
                        store.forget(saved.identity)
                        onBack()
                    },
                )
                return@Column
            }

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 8.dp)
                    .padding(bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                if (problem != null) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.surface,
                        border = BorderStroke(1.dp, colors.danger.copy(alpha = 0.4f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = problem!!,
                            color = colors.danger,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }

                if (saved == null) {
                    StartGateContent(
                        date = date,
                        workout = workout,
                        session = session,
                        certified = certified,
                        initialReady = initial.isSuccess,
                        freestyle = freestyle,
                        canPickFreestyleExercise = loadExercises != null,
                        onStartPlanned = { restart ->
                            try {
                                entry = store.start(
                                    LiftJournal.start(scope, planId, planVersion, requireNotNull(workout), session, sets, certified, restart, plan)
                                )
                                mountedIdentity = entry?.identity
                                wake.trySend(Unit)
                                problem = null
                            } catch (_: Exception) {
                                problem = "This workout cannot start from the current plan. Refresh and try again."
                            }
                        },
                        onResumeFreestyle = {
                            if (!syncing) tasks.launch {
                                syncing = true
                                try {
                                    val catalogById = if (loadExercises != null) {
                                        try {
                                            loadExercises()
                                                .mapNotNull { row -> row.string("id")?.let { it to row } }
                                                .toMap()
                                        } catch (e: CancellationException) {
                                            throw e
                                        } catch (_: Exception) {
                                            emptyMap()
                                        }
                                    } else emptyMap()
                                    entry = store.start(
                                        LiftJournal.startFreestyle(
                                            scope = scope,
                                            planId = planId,
                                            version = planVersion,
                                            session = session,
                                            sets = sets,
                                            certified = certified,
                                            catalogById = catalogById,
                                        )
                                    )
                                    mountedIdentity = entry?.identity
                                    wake.trySend(Unit)
                                    problem = null
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    problem = "This freestyle workout could not be opened. Refresh and try again."
                                } finally {
                                    syncing = false
                                }
                            }
                        },
                        onChooseFirstFreestyleExercise = { showFreestyleStartPicker = true },
                    )
                    return@Column
                }

                val pending = saved.operations.size
                if (pending > 0) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.surface2,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = if (syncing) "Syncing…"
                                else "$pending pending ${if (pending == 1) "change" else "changes"} saved on this device",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.text,
                                modifier = Modifier.weight(1f),
                            )
                            if (!syncing) {
                                TextButton(onClick = { wake.trySend(Unit) }) {
                                    Text("Retry sync", color = colors.accent, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }

                if (mismatch) {
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(
                                text = "The current plan or session needs verification. Your saved workout is still on this device.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.text,
                            )
                            OutlinedButton(onClick = {
                                tasks.launch {
                                    try {
                                        reload()
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        problem = e.localizedMessage
                                    }
                                }
                            }) {
                                Text("Refresh workout")
                            }
                        }
                    }
                }

                if (swapping) {
                    Text("Swapping exercise…", style = MaterialTheme.typography.bodyMedium, color = colors.muted)
                }

                if (!saved.closing && !mismatch && !swapping) {
                    RunnerControls(
                        saved = saved,
                        allSets = allSets,
                        attemptedOpIds = attemptedOpIds,
                        canSwap = !syncing && pending == 0 && saved.sessionId != null && !saved.freestyle && loadExercises != null,
                        loadExercises = loadExercises,
                        edit = { queue, change -> edit(queue, change) },
                        editPendingSet = { setId, fields -> editPendingSet(setId, fields) },
                        onOpenFinish = { showFinishSheet = true },
                        swap = { slotId, replacementId ->
                            swapping = true
                            tasks.launch {
                                syncing = true
                                try {
                                    val current = requireNotNull(store.read())
                                    check(
                                        current.identity == saved.identity &&
                                            current.slots.any { it.id() == slotId } &&
                                            current.operations.isEmpty()
                                    )
                                    val body = buildJsonObject {
                                        put("to_exercise", replacementId)
                                        put("expected_attempt", current.attempt)
                                        put("expected_version", current.version)
                                        put("expected_revision", current.swaps()?.long("revision") ?: 0)
                                    }
                                    val result = net("POST", "/api/sessions/${requireNotNull(current.sessionId)}/exercises/$slotId/swap", body)
                                    check(current.accepts(result))
                                    entry = store.edit(current.identity) {
                                        if ((result.long("updated_at") ?: -1) >= (it.session?.long("updated_at") ?: -1)) {
                                            it.copy(session = result)
                                        } else it
                                    }
                                    problem = null
                                    reload()
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    problem = "Swap could not be confirmed. Refresh before trying again."
                                } finally {
                                    syncing = false
                                    swapping = false
                                }
                            }
                        },
                    )
                }

                val discarding = saved.operations.any { it.action == "discard" }
                if (saved.closing) {
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = if (discarding) "Discard saved on this device. Waiting for sync."
                            else "Finish saved on this device. The workout will show as completed after sync.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.text,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }

                if (!syncing && (mismatch || problem != null)) {
                    TextButton(onClick = { confirmRemoveDraft = true }) {
                        Text("Remove local workout draft", color = colors.danger, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }

    if (showFreestyleStartPicker && loadExercises != null && saved == null) {
        ExerciseCatalogPickerSheet(
            title = "Start freestyle",
            subtitle = "Choose your first exercise. Add more as you go; your saved workouts stay unchanged.",
            confirmLabel = "Start freestyle",
            loadCatalog = loadExercises,
            onDismiss = { showFreestyleStartPicker = false },
            onConfirm = { chosen ->
                showFreestyleStartPicker = false
                val prev = lastTimePerformance(
                    exerciseId = chosen.id(),
                    allSets = allSets,
                    excludeSessionId = session?.string("id"),
                    isTimed = chosen.string("modality") in setOf("timed", "cardio"),
                )
                try {
                    entry = store.start(
                        LiftJournal.startFreestyle(
                            scope = scope,
                            planId = planId,
                            version = planVersion,
                            session = session,
                            sets = sets,
                            certified = certified,
                            initialSlots = listOf(freestyleSlotFromCatalog(chosen, 0, prev)),
                        )
                    )
                    mountedIdentity = entry?.identity
                    wake.trySend(Unit)
                    problem = null
                } catch (_: Exception) {
                    problem = "Could not start freestyle workout. Refresh and try again."
                }
            },
        )
    }

    if (showFinishSheet && saved != null && !saved.closing) {
        val notes = saved.drafts["notes"] ?: saved.session?.string("notes").orEmpty()
        val fatigue = saved.drafts["fatigue"] ?: saved.session?.string("perceived_fatigue").orEmpty()
        FinishWorkoutSheet(
            saved = saved,
            notes = notes,
            fatigue = fatigue,
            onNotesChange = { value -> edit(false) { it.draft("notes", value) } },
            onFatigueChange = { value -> edit(false) { it.draft("fatigue", value) } },
            onDismiss = { showFinishSheet = false },
            onFinish = {
                showFinishSheet = false
                val edited = "notes" in saved.drafts || "fatigue" in saved.drafts
                edit(true) { it.finish(notes, fatigue.toIntOrNull(), edited) }
            },
            onRequestDiscard = {
                showFinishSheet = false
                showDiscardDialog = true
            },
        )
    }

    if (showDiscardDialog && saved != null) {
        AlertDialog(
            onDismissRequest = { showDiscardDialog = false },
            title = { Text("Discard this workout?") },
            text = { Text("All sets for this workout attempt will be removed from your history.") },
            confirmButton = {
                TextButton(onClick = { showDiscardDialog = false; edit(true) { it.discard() } }) {
                    Text("Discard workout", color = colors.danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDiscardDialog = false }) { Text("Keep workout") }
            },
        )
    }

    if (confirmRemoveDraft && saved != null) {
        AlertDialog(
            onDismissRequest = { confirmRemoveDraft = false },
            title = { Text("Remove this local draft?") },
            text = { Text("Any unsynced changes for this workout will be lost. Sets already received by Très Fort stay in your history.") },
            confirmButton = {
                TextButton(onClick = {
                    store.forget(saved.identity)
                    showRest(context, scope, 0)
                    confirmRemoveDraft = false
                    onBack()
                }) { Text("Remove draft", color = colors.danger) }
            },
            dismissButton = {
                TextButton(onClick = { confirmRemoveDraft = false }) { Text("Keep draft") }
            },
        )
    }
}

@Composable
private fun StartGateContent(
    date: LocalDate,
    workout: JsonObject?,
    session: JsonObject?,
    certified: Boolean,
    initialReady: Boolean,
    freestyle: Boolean,
    canPickFreestyleExercise: Boolean,
    onStartPlanned: (restart: Boolean) -> Unit,
    onResumeFreestyle: () -> Unit,
    onChooseFirstFreestyleExercise: () -> Unit,
) {
    val colors = TresFortTheme.colors
    var restartDialog by rememberSaveable { mutableStateOf(false) }
    val discarded = session?.string("status") == "discarded"
    val slots = workout?.rows("exercises").orEmpty()

    HeroContent {
        val heroColors = TresFortTheme.colors
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = heroColors.hero,
            border = if (colors.dark) BorderStroke(1.dp, heroColors.heroEdge) else null,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)).uppercase(),
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.6.sp,
                    color = heroColors.muted,
                )
                Text(
                    text = workout?.string("name") ?: if (freestyle) "Freestyle" else "Workout",
                    fontFamily = displayFace,
                    fontSize = 40.sp,
                    lineHeight = 42.sp,
                    color = heroColors.text,
                )
                Text(
                    text = when {
                        !certified -> "Sync your plan before starting this workout."
                        freestyle -> "Log exercises as you go. Your saved workouts stay unchanged."
                        slots.size == 1 -> "1 exercise ready"
                        else -> "${slots.size} exercises ready"
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = heroColors.muted,
                )
                Spacer(Modifier.height(4.dp))
                if (freestyle) {
                    val hasActiveFreestyle = session != null && session.string("kind") == "freestyle"
                    SignalPillButton(
                        enabled = initialReady && certified && (hasActiveFreestyle || canPickFreestyleExercise),
                        onClick = {
                            if (hasActiveFreestyle) onResumeFreestyle()
                            else onChooseFirstFreestyleExercise()
                        },
                        modifier = Modifier.fillMaxWidth().height(50.dp),
                    ) {
                        Text(
                            text = if (hasActiveFreestyle) "Resume freestyle" else "Choose first exercise",
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp,
                        )
                    }
                } else {
                    SignalPillButton(
                        enabled = initialReady && workout != null && certified &&
                            session?.string("status") !in setOf("completed", "skipped"),
                        onClick = { if (discarded) restartDialog = true else onStartPlanned(false) },
                        modifier = Modifier.fillMaxWidth().height(50.dp),
                    ) {
                        Text(
                            text = when {
                                discarded -> "Restart workout"
                                session?.string("status") == "in_progress" -> "Resume workout"
                                else -> "Start workout"
                            },
                            fontWeight = FontWeight.Bold,
                            fontSize = 16.sp,
                        )
                    }
                }
            }
        }
    }

    if (!freestyle && slots.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker("Exercises", modifier = Modifier.padding(horizontal = 4.dp))
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.fillMaxWidth()) {
                    slots.forEachIndexed { idx, slot ->
                        if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = slot.string("exercise_name") ?: "Exercise",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.text,
                                )
                                val setsCount = slot.long("target_sets")?.let { if (it == 1L) "1 set" else "$it sets" }
                                val detail = listOfNotNull(setsCount, targetInlineSummary(slot).takeIf { it.isNotEmpty() })
                                    .joinToString(" · ")
                                if (detail.isNotEmpty()) {
                                    Text(
                                        text = detail,
                                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                        color = colors.muted,
                                    )
                                }
                            }
                            if (slot.flag("is_warmup")) {
                                Text("Warm-up", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                            }
                        }
                    }
                }
            }
        }
    }

    if (restartDialog) {
        AlertDialog(
            onDismissRequest = { restartDialog = false },
            title = { Text("Start a new attempt?") },
            text = { Text("Your discarded sets stay out of this workout.") },
            confirmButton = {
                TextButton(onClick = { restartDialog = false; onStartPlanned(true) }) { Text("Restart workout") }
            },
            dismissButton = {
                TextButton(onClick = { restartDialog = false }) { Text("Cancel") }
            },
        )
    }
}

private typealias EditLift = (Boolean, (LiftJournal) -> LiftJournal) -> Unit

@Composable
private fun RunnerControls(
    saved: LiftJournal,
    allSets: List<JsonObject>,
    attemptedOpIds: Set<String>,
    canSwap: Boolean,
    loadExercises: (suspend () -> List<JsonObject>)?,
    edit: EditLift,
    editPendingSet: (String, JsonObject) -> Unit,
    onOpenFinish: () -> Unit,
    swap: (String, String) -> Unit,
) {
    val colors = TresFortTheme.colors
    val activeSlot = saved.activeSlot()
    val now = remember { mutableLongStateOf(System.currentTimeMillis()) }

    LaunchedEffect(saved.restUntil, saved.timedUntil) {
        now.longValue = System.currentTimeMillis()
        while (now.longValue < maxOf(saved.restUntil, saved.timedUntil)) {
            delay(500)
            now.longValue = System.currentTimeMillis()
        }
    }

    val context = LocalContext.current
    var notificationRequested by rememberSaveable { mutableStateOf(false) }
    val latest by rememberUpdatedState(saved)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) showRest(context, latest.scope, latest.restUntil)
    }

    var showSwapPicker by remember { mutableStateOf(false) }
    var showAddFreestylePicker by remember { mutableStateOf(false) }
    var showExerciseSwitcher by remember { mutableStateOf(false) }
    var showEffortNotes by remember { mutableStateOf(false) }
    var editingRow by remember { mutableStateOf<Pair<String, JsonObject>?>(null) }
    var directInput by remember { mutableStateOf<String?>(null) } // "weight" or "amount"
    var showAllSets by rememberSaveable(saved.identity) { mutableStateOf(false) }

    fun draft(key: String, value: String) = edit(false) { it.draft(key, value) }

    // Rest timer pill bar
    if (saved.restUntil > now.longValue) {
        val remaining = (saved.restUntil - now.longValue + 999) / 1000
        HeroContent {
            val heroColors = TresFortTheme.colors
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = heroColors.hero,
                border = if (colors.dark) BorderStroke(1.dp, heroColors.heroEdge) else null,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(
                            text = "REST",
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 1.6.sp,
                            color = heroColors.muted,
                        )
                        Text(
                            text = formatCountdown(remaining),
                            fontFamily = numberFace,
                            fontSize = 24.sp,
                            color = heroColors.text,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        TextButton(
                            onClick = {
                                val nextUntil = (saved.restUntil - 15_000L).coerceAtLeast(System.currentTimeMillis())
                                edit(false) { it.copy(restUntil = if (nextUntil <= System.currentTimeMillis()) 0 else nextUntil) }
                            },
                            contentPadding = PaddingValues(horizontal = 8.dp),
                        ) {
                            Text("−15s", color = heroColors.muted, fontFamily = numberFace, fontSize = 13.sp)
                        }
                        TextButton(
                            onClick = {
                                edit(false) { it.copy(restUntil = it.restUntil + 15_000L) }
                            },
                            contentPadding = PaddingValues(horizontal = 8.dp),
                        ) {
                            Text("+15s", color = heroColors.muted, fontFamily = numberFace, fontSize = 13.sp)
                        }
                        TextButton(
                            onClick = { edit(false) { it.copy(restUntil = 0) } },
                            contentPadding = PaddingValues(horizontal = 10.dp),
                        ) {
                            Text("End rest", color = heroColors.signal, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }

    if (activeSlot != null) {
        val ex = saved.effective(activeSlot)
        key(ex.id(), ex.string("exercise_id")) {
        val slots = saved.slots
        val slotIndex = slots.indexOfFirst { it.id() == activeSlot.id() }.coerceAtLeast(0)
        val name = ex.string("exercise_name") ?: "Exercise"
        val group = ex.string("group_id")
        val doneCount = saved.count(activeSlot)
        val targetSets = (ex.long("target_sets") ?: 1L).toInt()
        val timed = ex.timed()
        val modality = ex.string("exercise_modality") ?: "weight"
        val allowNegative = modality in setOf("bw", "timed")
        val unit = ex.string("target_weight_unit") ?: "lb"
        val perHand = if (ex.string("exercise_load_mode") == "per_hand") " / hand" else ""
        val unilateral = ex.string("exercise_laterality") == "unilateral"
        val prefix = ex.id() + "/" + ex.string("exercise_id")

        val lastTime = remember(ex.string("exercise_id"), allSets, saved.sessionId, timed) {
            ex.string("exercise_id")?.let { exId ->
                lastTimePerformance(exId, allSets, saved.sessionId, timed)
            }
        }

        val defaultAmount = (ex.long("target_duration_s") ?: ex.long("target_reps") ?: 1L).toString()
        val defaultWeight = formatCanonicalNumber(ex.number("target_weight") ?: 0.0)
        val amountText = saved.drafts["$prefix/amount"] ?: defaultAmount
        val weightText = saved.drafts["$prefix/weight"] ?: defaultWeight
        val effortText = saved.drafts["$prefix/rpe"].orEmpty()
        val noteText = saved.drafts["$prefix/note"].orEmpty()

        val amountValue = amountText.toIntOrNull()
        val weightValue = parseLoadInput(weightText)
        val rpeValue = parseLoadInput(effortText)
        val valid = amountValue != null && amountValue > 0 &&
            weightValue != null && weightValue.isFinite() &&
            (weightValue >= 0 || allowNegative) &&
            (effortText.isBlank() || rpeValue != null && rpeValue in 1.0..10.0)

        // Progress header row: "EXERCISE 1 OF 5" + progress dots (tappable to switch exercises)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable { showExerciseSwitcher = true }
                .padding(horizontal = 2.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            SectionKicker(
                text = if (saved.freestyle) "Exercise ${slotIndex + 1}"
                else "Exercise ${slotIndex + 1} of ${slots.size}",
            )
            if (slots.size > 1) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    slots.forEach { s ->
                        val sDone = !saved.freestyle && saved.count(s) >= (s.long("target_sets") ?: 1L)
                        val sCurrent = s.id() == activeSlot.id()
                        val dotColor = when {
                            sCurrent -> colors.signalFill
                            sDone -> colors.done
                            else -> colors.dim.copy(alpha = 0.55f)
                        }
                        Box(
                            modifier = Modifier
                                .height(7.dp)
                                .width(if (sCurrent) 18.dp else 7.dp)
                                .clip(CircleShape)
                                .background(dotColor),
                        )
                    }
                }
            }
        }

        // Bebas Neue exercise title + optional warm-up/group pills + target/last-time line
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = name,
                fontFamily = displayFace,
                fontSize = 44.sp,
                lineHeight = 46.sp,
                color = colors.text,
            )
            val setHead = when {
                saved.freestyle -> "Set ${doneCount + 1}"
                group != null -> "Round ${doneCount + 1} of $targetSets"
                doneCount >= targetSets -> "Extra set ${doneCount + 1}"
                else -> "Set ${doneCount + 1} of $targetSets"
            }
            val targetStr = if (saved.freestyle) "" else targetInlineSummary(ex)
            val metaLine = buildList {
                add(setHead)
                if (targetStr.isNotEmpty()) add("target $targetStr")
                lastTime?.let { add("last time ${it.label}") }
            }.joinToString(" · ")
            Text(
                text = metaLine,
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = colors.muted,
            )
            if (ex.flag("is_warmup")) {
                Text("Prescribed warm-up", style = MaterialTheme.typography.labelMedium, color = colors.accent, fontWeight = FontWeight.SemiBold)
            }
            ex.string("cues")?.takeIf(String::isNotBlank)?.let { cues ->
                Text(cues, style = MaterialTheme.typography.bodySmall, color = colors.muted)
            }
        }

        // Look C Stepper Card (weight + reps/duration in tabular JetBrains Mono)
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp)) {
                if (modality != "cardio") {
                    StepperRow(
                        displayValue = weightValue?.let(::formatLoadNumber) ?: weightText,
                        unitLabel = "$unit$perHand",
                        decrementLabel = "Decrease weight",
                        incrementLabel = "Increase weight",
                        onDecrement = {
                            val base = weightValue ?: 0.0
                            draft("$prefix/weight", formatCanonicalNumber(stepWeight(base, -1, unit, allowNegative)))
                        },
                        onIncrement = {
                            val base = weightValue ?: 0.0
                            draft("$prefix/weight", formatCanonicalNumber(stepWeight(base, +1, unit, allowNegative)))
                        },
                        onEditDirect = { directInput = "weight" },
                    )
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 14.dp),
                        thickness = 1.dp,
                        color = colors.surface2,
                    )
                }

                val amountUnit = when {
                    timed -> "sec"
                    unilateral -> "reps / side"
                    else -> "reps"
                }
                val amountStep = if (timed) 5 else 1
                StepperRow(
                    displayValue = amountText,
                    unitLabel = amountUnit,
                    decrementLabel = if (timed) "Decrease duration" else "Decrease reps",
                    incrementLabel = if (timed) "Increase duration" else "Increase reps",
                    onDecrement = {
                        val base = amountValue ?: 1
                        draft("$prefix/amount", (base - amountStep).coerceAtLeast(1).toString())
                    },
                    onIncrement = {
                        val base = amountValue ?: 0
                        draft("$prefix/amount", (base + amountStep).toString())
                    },
                    onEditDirect = { directInput = "amount" },
                )

                if (timed) {
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 14.dp),
                        thickness = 1.dp,
                        color = colors.surface2,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        if (saved.timedUntil == 0L) {
                            Text("Timed set", style = MaterialTheme.typography.bodySmall, color = colors.muted)
                            OutlinedButton(
                                enabled = amountValue != null && amountValue > 0,
                                onClick = {
                                    edit(false) {
                                        it.copy(timedUntil = System.currentTimeMillis() + requireNotNull(amountValue) * 1000L)
                                    }
                                },
                                shape = CircleShape,
                            ) {
                                Text("Start timer", fontWeight = FontWeight.SemiBold)
                            }
                        } else {
                            val remaining = ((saved.timedUntil - now.longValue + 999) / 1000).coerceAtLeast(0)
                            Text(
                                text = if (remaining > 0) "Timer · ${formatCountdown(remaining)}" else "Time complete",
                                fontFamily = numberFace,
                                fontSize = 18.sp,
                                color = if (remaining > 0) colors.signal else colors.done,
                            )
                            TextButton(onClick = { edit(false) { it.copy(timedUntil = 0) } }) {
                                Text("Reset", color = colors.accent, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                }
            }
        }

        // Primary orange pill CTA: "Log set N"
        SignalPillButton(
            enabled = valid,
            onClick = {
                if (!notificationRequested && Build.VERSION.SDK_INT >= 33 &&
                    context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    notificationRequested = true
                    permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
                edit(true) { current ->
                    check(current.count(activeSlot) == doneCount) { "That set was already logged." }
                    val logged = current.log(
                        slotId = activeSlot.id(),
                        amount = requireNotNull(amountValue),
                        weight = requireNotNull(weightValue),
                        rpe = rpeValue,
                        now = System.currentTimeMillis(),
                        notes = noteText.takeIf { it.isNotBlank() },
                    )
                    // Clear per-set RPE/note after logging while keeping weight & reps carried forward
                    logged.copy(drafts = logged.drafts - "$prefix/rpe" - "$prefix/note")
                }
            },
            modifier = Modifier.fillMaxWidth().height(52.dp),
        ) {
            Text("Log set ${doneCount + 1}", fontWeight = FontWeight.Bold, fontSize = 17.sp)
        }

        // Quiet secondary action strip (Look C)
        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (saved.freestyle) {
                TextButton(
                    enabled = loadExercises != null,
                    onClick = { showAddFreestylePicker = true },
                ) {
                    Text("Add exercise", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            } else {
                TextButton(
                    enabled = canSwap,
                    onClick = { showSwapPicker = true },
                ) {
                    Text("Swap", color = if (canSwap) colors.accent else colors.dim, fontWeight = FontWeight.SemiBold)
                }
                TextButton(onClick = { edit(false) { it.skipSlot(activeSlot.id()) } }) {
                    Text("Skip", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
            val notesTag = when {
                effortText.isNotBlank() && noteText.isNotBlank() -> "Notes · RPE $effortText"
                effortText.isNotBlank() -> "RPE $effortText"
                noteText.isNotBlank() -> "Notes •"
                else -> "Notes"
            }
            TextButton(onClick = { showEffortNotes = true }) {
                Text(notesTag, color = colors.accent, fontWeight = FontWeight.SemiBold)
            }
            if (slots.size > 1 || saved.skipped.isNotEmpty()) {
                TextButton(onClick = { showExerciseSwitcher = true }) {
                    Text("Exercises", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        // SETS section for the current exercise (Look C)
        val currentSlotSets = saved.setsForSlot(activeSlot)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker("Sets", modifier = Modifier.padding(horizontal = 4.dp))
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.fillMaxWidth()) {
                    currentSlotSets.forEachIndexed { idx, row ->
                        if (idx > 0) HorizontalDivider(modifier = Modifier.padding(start = 52.dp), thickness = 1.dp, color = colors.surface2)
                        val rowId = row.id()
                        val canEditSynced = saved.rows.containsKey(rowId) &&
                            saved.operations.none { it.target == rowId || it.id == rowId }
                        val canEditPending = saved.canEditPendingLog(rowId, attemptedOpIds)
                        val canEdit = canEditSynced || canEditPending
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 52.dp)
                                .clickable(enabled = canEdit) { editingRow = name to row }
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 20.dp, tint = colors.done)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "Set ${idx + 1} · ${row.renderSet()}",
                                    style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                                    fontWeight = FontWeight.Medium,
                                    color = colors.text,
                                )
                                val extraNote = listOfNotNull(
                                    row.number("rpe")?.let { "RPE ${formatLoadNumber(it)}" },
                                    row.string("notes")?.takeIf(String::isNotBlank),
                                ).joinToString(" · ")
                                if (extraNote.isNotEmpty()) {
                                    Text(extraNote, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                }
                            }
                            Text(
                                text = if (canEdit) "Edit" else "Syncing",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = if (canEdit) colors.muted else colors.dim,
                            )
                        }
                    }

                    // Active set row with orange chevron
                    if (currentSlotSets.isNotEmpty()) {
                        HorizontalDivider(modifier = Modifier.padding(start = 52.dp), thickness = 1.dp, color = colors.surface2)
                    }
                    val previewText = when {
                        timed -> "${amountValue?.let { formatSecondsShort(it.toLong()) } ?: "${amountText}s"}"
                        weightValue != null && weightValue > 0 -> "$amountText × ${formatLoadNumber(weightValue)} $unit"
                        weightValue != null && weightValue < 0 -> "$amountText × BW−${formatLoadNumber(-weightValue)} $unit"
                        else -> "$amountText reps"
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 50.dp)
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Box(modifier = Modifier.size(20.dp), contentAlignment = Alignment.Center) {
                            TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 16.dp, tint = colors.signal)
                        }
                        Text(
                            text = "Set ${doneCount + 1} · $previewText",
                            style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                            fontWeight = FontWeight.SemiBold,
                            color = colors.text,
                        )
                    }

                    // Remaining planned sets summary row
                    if (!saved.freestyle && doneCount + 1 < targetSets) {
                        val firstRem = doneCount + 2
                        val remLabel = when {
                            firstRem == targetSets -> "Set $targetSets"
                            firstRem + 1 == targetSets -> "Sets $firstRem and $targetSets"
                            else -> "Sets $firstRem–$targetSets"
                        }
                        HorizontalDivider(modifier = Modifier.padding(start = 52.dp), thickness = 1.dp, color = colors.surface2)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 46.dp)
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(modifier = Modifier.size(20.dp), contentAlignment = Alignment.Center) {
                                Box(Modifier.size(6.dp).clip(CircleShape).background(colors.dim))
                            }
                            Text(
                                text = remLabel,
                                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                                color = colors.muted,
                            )
                        }
                    }
                }
            }
        }

        // Next exercise footer (Look C)
        val upcomingSlot = saved.upcomingAfter(activeSlot)
        if (upcomingSlot != null) {
            val upcomingEff = saved.effective(upcomingSlot)
            Text(
                text = nextFooterSummary(upcomingEff),
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = colors.muted,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { edit(false) { it.focus(upcomingSlot.id()) } }
                    .padding(horizontal = 4.dp, vertical = 6.dp),
            )
        }

        // Direct numeric input sheet when tapping weight or reps value
        if (directInput == "weight") {
            DirectNumberSheet(
                title = "Weight",
                unitLabel = "Weight ($unit$perHand)",
                initialValue = weightText,
                allowDecimal = true,
                allowNegative = allowNegative,
                onDismiss = { directInput = null },
                onApply = { value ->
                    directInput = null
                    draft("$prefix/weight", value)
                },
            )
        } else if (directInput == "amount") {
            DirectNumberSheet(
                title = if (timed) "Duration" else "Reps",
                unitLabel = if (timed) "Seconds" else if (unilateral) "Reps per side" else "Reps",
                initialValue = amountText,
                allowDecimal = false,
                allowNegative = false,
                onDismiss = { directInput = null },
                onApply = { value ->
                    directInput = null
                    draft("$prefix/amount", value)
                },
            )
        }

        if (showEffortNotes) {
            EffortAndNotesSheet(
                exerciseName = name,
                initialRpe = effortText,
                initialNote = noteText,
                onDismiss = { showEffortNotes = false },
                onApply = { newRpe, newNote ->
                    showEffortNotes = false
                    edit(false) { current ->
                        var updated = current.draft("$prefix/rpe", newRpe)
                        updated = updated.draft("$prefix/note", newNote)
                        updated
                    }
                },
            )
        }

        if (showSwapPicker && loadExercises != null) {
            ExerciseCatalogPickerSheet(
                title = "Swap exercise",
                subtitle = "Replace $name for this workout only. Your saved plan stays unchanged.",
                confirmLabel = "Swap for this session",
                loadCatalog = loadExercises,
                excludeExerciseId = ex.string("exercise_id"),
                requireTimed = timed,
                onDismiss = { showSwapPicker = false },
                onConfirm = { chosen ->
                    showSwapPicker = false
                    swap(activeSlot.id(), chosen.id())
                },
            )
        }
        }
    } else if (saved.freestyle && saved.slots.isEmpty()) {
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = "Freestyle lift",
                    fontFamily = displayFace,
                    fontSize = 34.sp,
                    color = colors.text,
                )
                Text(
                    text = "Add your first exercise to start logging sets.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.muted,
                )
                SignalPillButton(
                    enabled = loadExercises != null,
                    onClick = { showAddFreestylePicker = true },
                    modifier = Modifier.fillMaxWidth().height(50.dp),
                ) {
                    Text("Add exercise", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                }
            }
        }
    } else {
        // All planned sets complete (or skipped) — prompt to finish or revisit
        val workingSets = saved.visibleSets().filter { !it.flag("is_warmup") }
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 24.dp, tint = colors.done)
                    Text(
                        text = "All sets done",
                        fontFamily = displayFace,
                        fontSize = 34.sp,
                        color = colors.text,
                    )
                }
                Text(
                    text = "${workingSets.size} working ${if (workingSets.size == 1) "set" else "sets"} logged. Finish to save your workout summary and personal records.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.muted,
                )
                SignalPillButton(
                    onClick = onOpenFinish,
                    modifier = Modifier.fillMaxWidth().height(50.dp),
                ) {
                    Text("Finish workout", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (saved.freestyle && loadExercises != null) {
                        TextButton(onClick = { showAddFreestylePicker = true }) {
                            Text("Add exercise", color = colors.accent, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    if (saved.skipped.isNotEmpty()) {
                        TextButton(onClick = { edit(false) { it.copy(skipped = emptySet()) } }) {
                            Text("Revisit skipped", color = colors.accent, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    if (saved.slots.isNotEmpty()) {
                        TextButton(onClick = { showExerciseSwitcher = true }) {
                            Text("Exercises", color = colors.accent, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }

    // All logged sets across the workout (collapsible review & edit)
    val allVisible = saved.visibleSets()
    val hasOtherSets = activeSlot == null || allVisible.size > saved.setsForSlot(activeSlot).size
    if (allVisible.isNotEmpty() && hasOtherSets) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable { showAllSets = !showAllSets }
                    .padding(horizontal = 4.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                SectionKicker("All logged sets (${allVisible.size})")
                Text(
                    text = if (showAllSets) "Hide" else "Review",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.accent,
                )
            }
            if (showAllSets) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        allVisible.asReversed().forEachIndexed { idx, row ->
                            if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                            val title = saved.slots
                                .firstOrNull {
                                    if (saved.freestyle) it.string("exercise_id") == row.string("exercise_id")
                                    else it.id() == row.string("template_exercise_id")
                                }
                                ?.let(saved::effective)
                                ?.takeIf { it.string("exercise_id") == row.string("exercise_id") }
                                ?.string("exercise_name")
                                ?: row.string("exercise_id")
                                ?: "Set"
                            val rowId = row.id()
                            val canEdit = (saved.rows.containsKey(rowId) &&
                                saved.operations.none { it.target == rowId || it.id == rowId }) ||
                                saved.canEditPendingLog(rowId, attemptedOpIds)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 50.dp)
                                    .clickable(enabled = canEdit) { editingRow = title to row }
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                    Text(
                                        text = row.renderSet(),
                                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                        color = colors.muted,
                                    )
                                }
                                Text(
                                    text = if (canEdit) "Edit" else "Syncing",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (canEdit) colors.accent else colors.dim,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showExerciseSwitcher) {
        ExerciseSwitcherSheet(
            saved = saved,
            activeSlotId = activeSlot?.id(),
            onDismiss = { showExerciseSwitcher = false },
            onSelect = { slotId ->
                showExerciseSwitcher = false
                edit(false) { it.focus(slotId) }
            },
            onRevisitSkipped = {
                showExerciseSwitcher = false
                edit(false) { it.copy(skipped = emptySet()) }
            },
        )
    }

    if (showAddFreestylePicker && saved.freestyle && loadExercises != null) {
        ExerciseCatalogPickerSheet(
            title = "Add an exercise",
            subtitle = "Choose another exercise, or return to one already in this workout.",
            confirmLabel = "Add to workout",
            loadCatalog = loadExercises,
            existingIds = saved.slots.mapNotNull { it.string("exercise_id") }.toSet(),
            onDismiss = { showAddFreestylePicker = false },
            onConfirm = { chosen ->
                showAddFreestylePicker = false
                val prev = lastTimePerformance(
                    exerciseId = chosen.id(),
                    allSets = allSets,
                    excludeSessionId = saved.sessionId,
                    isTimed = chosen.string("modality") in setOf("timed", "cardio"),
                )
                edit(false) { it.addFreestyleExercise(chosen, prev) }
            },
        )
    }

    editingRow?.let { (exerciseTitle, row) ->
        val rowId = row.id()
        val isPendingOffline = !saved.rows.containsKey(rowId)
        EditSetSheet(
            exerciseTitle = exerciseTitle,
            row = row,
            isPendingOffline = isPendingOffline,
            onDismiss = { editingRow = null },
            onSave = { fields ->
                editingRow = null
                if (isPendingOffline) {
                    editPendingSet(rowId, fields)
                } else {
                    edit(true) { it.correct(row, fields) }
                }
            },
        )
    }
}

@Composable
private fun StepperRow(
    displayValue: String,
    unitLabel: String,
    decrementLabel: String,
    incrementLabel: String,
    onDecrement: () -> Unit,
    onIncrement: () -> Unit,
    onEditDirect: () -> Unit,
) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(colors.surface2)
                .clickable(onClick = onDecrement)
                .semantics { contentDescription = decrementLabel },
            contentAlignment = Alignment.Center,
        ) {
            TrainingGlyph(TrainingIcon.MINUS, size = 20.dp, tint = colors.text)
        }

        Column(
            modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(12.dp))
                .clickable(onClick = onEditDirect)
                .padding(vertical = 2.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = displayValue,
                fontFamily = numberFace,
                fontSize = 36.sp,
                lineHeight = 40.sp,
                color = colors.text,
                maxLines = 1,
            )
            Text(
                text = unitLabel,
                style = MaterialTheme.typography.labelMedium,
                color = colors.muted,
            )
        }

        Box(
            modifier = Modifier
                .size(48.dp)
                .clip(RoundedCornerShape(24.dp))
                .background(colors.surface2)
                .clickable(onClick = onIncrement)
                .semantics { contentDescription = incrementLabel },
            contentAlignment = Alignment.Center,
        ) {
            TrainingGlyph(TrainingIcon.PLUS, size = 20.dp, tint = colors.text)
        }
    }
}
