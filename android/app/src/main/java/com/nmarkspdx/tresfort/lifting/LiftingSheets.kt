package com.nmarkspdx.tresfort.lifting

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.*
import com.nmarkspdx.tresfort.core.WorkoutRecap
import com.nmarkspdx.tresfort.core.workoutRecap
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

internal fun catalogMatchesMeasure(candidate: JsonObject, requireTimed: Boolean?): Boolean {
    if (candidate.string("id") == "ex_outdoor_run") return false
    if (requireTimed == null) return true
    val modality = candidate.string("modality")
    val isTimed = modality in setOf("timed", "cardio") || candidate.string("unit") == "sec"
    return isTimed == requireTimed
}

internal fun filterExerciseCatalog(
    catalog: List<JsonObject>,
    query: String,
    excludeExerciseId: String? = null,
    requireTimed: Boolean? = null,
): List<JsonObject> {
    val needle = query.trim().lowercase(Locale.ROOT)
    return catalog.filter { row ->
        val id = row.string("id") ?: return@filter false
        if (id == excludeExerciseId) return@filter false
        if (!catalogMatchesMeasure(row, requireTimed)) return@filter false
        if (needle.isEmpty()) return@filter true
        val haystack = listOfNotNull(
            row.string("name"),
            row.string("primary_muscle"),
            row.string("modality"),
            row.string("aliases"),
        ).joinToString(" ").lowercase(Locale.ROOT)
        needle.split(Regex("\\s+")).all { it in haystack }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExerciseCatalogPickerSheet(
    title: String,
    subtitle: String,
    confirmLabel: String,
    loadCatalog: suspend () -> List<JsonObject>,
    excludeExerciseId: String? = null,
    requireTimed: Boolean? = null,
    existingIds: Set<String> = emptySet(),
    busy: Boolean = false,
    onDismiss: () -> Unit,
    onConfirm: (JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    var catalog by remember { mutableStateOf<List<JsonObject>?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var reloadNonce by remember { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(reloadNonce) {
        loadError = null
        try {
            catalog = loadCatalog()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            loadError = "Couldn’t load the exercise catalog. Check your connection and try again."
        }
    }

    val filtered = remember(catalog, query, excludeExerciseId, requireTimed) {
        filterExerciseCatalog(catalog.orEmpty(), query, excludeExerciseId, requireTimed)
    }
    val selected = remember(catalog, selectedId) {
        selectedId?.let { id -> catalog.orEmpty().firstOrNull { it.string("id") == id } }
    }

    ModalBottomSheet(onDismissRequest = { if (!busy) onDismiss() }, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.86f)
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(title, fontFamily = displayFace, fontSize = 30.sp, lineHeight = 32.sp, color = colors.text)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = colors.muted)

            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                placeholder = { Text("Search exercises or muscles") },
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            )

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when {
                    loadError != null -> Column(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(loadError!!, color = colors.danger, style = MaterialTheme.typography.bodyMedium)
                        OutlinedButton(onClick = { reloadNonce++ }) { Text("Try again") }
                    }
                    catalog == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = colors.accent)
                    }
                    filtered.isEmpty() -> Text(
                        text = if (query.isBlank()) "No compatible exercises available." else "No exercises match “$query”.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                        modifier = Modifier.padding(vertical = 16.dp),
                    )
                    else -> Column(
                        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
                    ) {
                        filtered.forEachIndexed { idx, row ->
                            val id = row.string("id") ?: return@forEachIndexed
                            val name = row.string("name") ?: id
                            val muscle = row.string("primary_muscle")?.replace('_', ' ')
                                ?.replaceFirstChar { it.titlecase() }
                            val modality = row.string("modality")?.replace('_', ' ')
                            val inWorkout = id in existingIds
                            val isSelected = selectedId == id
                            if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 52.dp)
                                    .clickable(enabled = !busy) { selectedId = id }
                                    .padding(vertical = 10.dp, horizontal = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = name,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = if (isSelected) FontWeight.Bold else FontWeight.SemiBold,
                                        color = colors.text,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    val meta = listOfNotNull(
                                        muscle,
                                        modality,
                                        if (inWorkout) "Already in workout" else null,
                                    ).joinToString(" · ")
                                    if (meta.isNotEmpty()) {
                                        Text(meta, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                                    }
                                }
                                if (isSelected) {
                                    TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 20.dp, tint = colors.accent)
                                }
                            }
                        }
                    }
                }
            }

            if (selected != null) {
                Text(
                    text = "Selected: ${selected.string("name") ?: selected.id()}",
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.text,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onDismiss, enabled = !busy) {
                    Text("Cancel", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
                SignalPillButton(
                    onClick = { selected?.let(onConfirm) },
                    enabled = selected != null && !busy,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(if (busy) "Saving…" else confirmLabel, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExerciseSwitcherSheet(
    saved: LiftJournal,
    activeSlotId: String?,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
    onRevisitSkipped: () -> Unit,
) {
    val colors = TresFortTheme.colors
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Exercises", fontFamily = displayFace, fontSize = 30.sp, color = colors.text)
            Text(
                text = if (saved.freestyle) "Switch to any exercise in this freestyle session."
                else "Jump to any exercise in any order.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
            )
            Surface(shape = RoundedCornerShape(14.dp), color = colors.bg, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.fillMaxWidth()) {
                    saved.slots.forEachIndexed { idx, slot ->
                        val eff = saved.effective(slot)
                        val doneCount = saved.count(slot)
                        val targetSets = (eff.long("target_sets") ?: 1L).toInt()
                        val isSkipped = slot.id() in saved.skipped
                        val isDone = !saved.freestyle && doneCount >= targetSets
                        val isCurrent = slot.id() == activeSlotId
                        if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 56.dp)
                                .clickable { onSelect(slot.id()) }
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            when {
                                isDone -> TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 20.dp, tint = colors.done)
                                isCurrent -> TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.signal)
                                else -> Box(
                                    modifier = Modifier.size(20.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Box(Modifier.size(7.dp).clip(CircleShape).background(colors.dim))
                                }
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = eff.string("exercise_name") ?: "Exercise",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.SemiBold,
                                    color = if (isDone || isSkipped) colors.muted else colors.text,
                                )
                                val statusText = when {
                                    saved.freestyle -> if (doneCount == 1) "1 set logged" else "$doneCount sets logged"
                                    isSkipped -> "Skipped · $doneCount of $targetSets sets"
                                    isDone -> "Done · $doneCount of $targetSets sets"
                                    else -> "$doneCount of $targetSets sets"
                                }
                                Text(
                                    text = statusText,
                                    style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                    color = if (isCurrent) colors.signal else colors.muted,
                                )
                            }
                        }
                    }
                }
            }
            if (saved.skipped.isNotEmpty()) {
                TextButton(onClick = onRevisitSkipped) {
                    Text("Revisit skipped exercises", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun EffortAndNotesSheet(
    exerciseName: String,
    initialRpe: String,
    initialNote: String,
    onDismiss: () -> Unit,
    onApply: (rpe: String, note: String) -> Unit,
) {
    val colors = TresFortTheme.colors
    var rpe by rememberSaveable { mutableStateOf(initialRpe) }
    var note by rememberSaveable { mutableStateOf(initialNote) }
    val validRpe = rpe.isBlank() || parseLoadInput(rpe)?.let { it in 1.0..10.0 } == true

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Effort & notes", fontFamily = displayFace, fontSize = 30.sp, color = colors.text)
            Text(
                text = "Optional RPE and note attached to your next $exerciseName set.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
            )
            SectionKicker("Effort (RPE 1–10)")
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                (6..10).forEach { value ->
                    val label = value.toString()
                    val selected = rpe == label
                    FilterChip(
                        selected = selected,
                        onClick = { rpe = if (selected) "" else label },
                        label = { Text(label, fontFamily = numberFace) },
                    )
                }
            }
            OutlinedTextField(
                value = rpe,
                onValueChange = { rpe = it },
                singleLine = true,
                label = { Text("Exact RPE (1–10, optional)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                isError = !validRpe,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = note,
                onValueChange = { note = it },
                label = { Text("Set note (optional)") },
                modifier = Modifier.fillMaxWidth(),
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                TextButton(onClick = { onApply("", "") }) {
                    Text("Clear", color = colors.muted)
                }
                Spacer(Modifier.weight(1f))
                SignalPillButton(
                    onClick = {
                        val canonicalRpe = parseLoadInput(rpe)?.let(::formatCanonicalNumber).orEmpty()
                        onApply(canonicalRpe, note.trim())
                    },
                    enabled = validRpe,
                ) {
                    Text("Save for next set", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DirectNumberSheet(
    title: String,
    unitLabel: String,
    initialValue: String,
    allowDecimal: Boolean,
    allowNegative: Boolean,
    onDismiss: () -> Unit,
    onApply: (String) -> Unit,
) {
    val colors = TresFortTheme.colors
    var text by rememberSaveable { mutableStateOf(initialValue) }
    val valid = if (allowDecimal) {
        parseLoadInput(text)?.let { allowNegative || it >= 0.0 } == true
    } else {
        text.trim().toIntOrNull()?.let { it > 0 } == true
    }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(title, fontFamily = displayFace, fontSize = 28.sp, color = colors.text)
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                singleLine = true,
                label = { Text(unitLabel) },
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (allowDecimal) KeyboardType.Decimal else KeyboardType.Number,
                ),
                isError = !valid,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onDismiss) { Text("Cancel", color = colors.accent) }
                Spacer(Modifier.width(8.dp))
                SignalPillButton(
                    onClick = {
                        val canonical = if (allowDecimal) {
                            parseLoadInput(text)?.let(::formatCanonicalNumber) ?: text.trim()
                        } else text.trim()
                        onApply(canonical)
                    },
                    enabled = valid,
                ) {
                    Text("Set value", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun EditSetSheet(
    exerciseTitle: String,
    row: JsonObject,
    isPendingOffline: Boolean,
    onDismiss: () -> Unit,
    onSave: (JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    val timed = row.flag("is_timed")
    val field = if (timed) "duration_s" else "reps"
    var amount by rememberSaveable { mutableStateOf(row.string(field).orEmpty()) }
    var weight by rememberSaveable {
        mutableStateOf(row.number("weight")?.let(::formatCanonicalNumber).orEmpty())
    }
    var effort by rememberSaveable { mutableStateOf(row.number("rpe")?.let(::formatCanonicalNumber).orEmpty()) }
    var notes by rememberSaveable { mutableStateOf(row.string("notes").orEmpty()) }
    var removing by rememberSaveable { mutableStateOf(false) }

    val parsedAmount = amount.trim().toIntOrNull()
    val parsedWeight = parseLoadInput(weight)
    val parsedEffort = parseLoadInput(effort)
    val valid = removing || (
        (parsedAmount ?: 0) > 0 &&
            parsedWeight != null &&
            (effort.isBlank() || parsedEffort?.let { it in 1.0..10.0 } == true)
        )

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = if (removing) "Remove logged set?" else "Edit set",
                fontFamily = displayFace,
                fontSize = 30.sp,
                color = colors.text,
            )
            Text(
                text = if (removing) {
                    "This $exerciseTitle set will be removed from your workout history."
                } else if (isPendingOffline) {
                    "$exerciseTitle · Saved on this device (editing before sync)."
                } else {
                    exerciseTitle
                },
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
            )
            if (!removing) {
                OutlinedTextField(
                    value = amount,
                    onValueChange = { amount = it },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    label = { Text(if (timed) "Seconds" else "Reps") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = weight,
                    onValueChange = { weight = it },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    label = { Text("Weight (${row.string("weight_unit") ?: "lb"})") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = effort,
                    onValueChange = { effort = it },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    label = { Text("Effort (RPE 1–10, optional)") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = notes,
                    onValueChange = { notes = it },
                    label = { Text("Set notes (optional)") },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (!removing) {
                    TextButton(onClick = { removing = true }) {
                        Text("Remove set", color = colors.danger, fontWeight = FontWeight.SemiBold)
                    }
                } else {
                    TextButton(onClick = { removing = false }) {
                        Text("Keep set", color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                }
                Spacer(Modifier.weight(1f))
                TextButton(onClick = onDismiss) {
                    Text("Cancel", color = colors.muted)
                }
                SignalPillButton(
                    enabled = valid,
                    onClick = {
                        onSave(buildJsonObject {
                            if (removing) {
                                put("deleted", true)
                            } else {
                                put(field, requireNotNull(parsedAmount))
                                put("weight", requireNotNull(parsedWeight))
                                put("rpe", parsedEffort?.let(::JsonPrimitive) ?: JsonNull)
                                put("notes", notes.trim().takeIf { it.isNotEmpty() }?.let(::JsonPrimitive) ?: JsonNull)
                            }
                        })
                    },
                ) {
                    Text(if (removing) "Remove" else "Save", fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FinishWorkoutSheet(
    saved: LiftJournal,
    notes: String,
    fatigue: String,
    onNotesChange: (String) -> Unit,
    onFatigueChange: (String) -> Unit,
    onDismiss: () -> Unit,
    onFinish: () -> Unit,
    onRequestDiscard: () -> Unit,
) {
    val colors = TresFortTheme.colors
    val workingSets = saved.visibleSets().filter { !it.flag("is_warmup") }
    val totalReps = workingSets.filter { !it.flag("is_timed") }.sumOf { it.long("reps") ?: 0L }
    val hasUnlogged = !saved.freestyle && saved.slots.any {
        it.id() !in saved.skipped && saved.count(it) < (it.long("target_sets") ?: 0L)
    }
    val validFatigue = fatigue.isBlank() || fatigue.toIntOrNull()?.let { it in 1..10 } == true

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = if (hasUnlogged) "Finish early?" else "Finish workout",
                fontFamily = displayFace,
                fontSize = 32.sp,
                color = colors.text,
            )
            Text(
                text = buildString {
                    append("${workingSets.size} working ${if (workingSets.size == 1) "set" else "sets"}")
                    if (totalReps > 0) append(" · $totalReps reps")
                    if (hasUnlogged) append(" · Unlogged sets won’t count.")
                },
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                color = colors.muted,
            )

            SectionKicker("Perceived fatigue (1–10, optional)")
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                (1..10).forEach { level ->
                    val label = level.toString()
                    val selected = fatigue == label
                    FilterChip(
                        selected = selected,
                        onClick = { onFatigueChange(if (selected) "" else label) },
                        label = { Text(label, fontFamily = numberFace) },
                    )
                }
            }

            OutlinedTextField(
                value = notes,
                onValueChange = onNotesChange,
                label = { Text("Workout notes (optional)") },
                modifier = Modifier.fillMaxWidth(),
            )

            SignalPillButton(
                onClick = onFinish,
                enabled = validFatigue,
                modifier = Modifier.fillMaxWidth().height(50.dp),
            ) {
                Text("Save and finish", fontWeight = FontWeight.Bold, fontSize = 16.sp)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onRequestDiscard) {
                    Text("Discard workout", color = colors.danger, fontWeight = FontWeight.SemiBold)
                }
                TextButton(onClick = onDismiss) {
                    Text("Keep training", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
internal fun WorkoutRecapView(
    saved: LiftJournal,
    date: LocalDate,
    request: LiftRequest,
    onDone: () -> Unit,
) {
    val colors = TresFortTheme.colors
    val discarded = saved.session?.string("status") == "discarded"
    val workoutName = saved.workout.string("name") ?: "Workout"
    val visibleSets = remember(saved) { saved.visibleSets() }

    var summaryJson by remember(saved.sessionId) {
        mutableStateOf(saved.session?.get("summary") as? JsonObject)
    }
    var loadingSummary by remember(saved.sessionId) {
        mutableStateOf(!discarded && summaryJson == null && saved.sessionId != null)
    }

    LaunchedEffect(saved.sessionId, discarded) {
        if (discarded || summaryJson != null || saved.sessionId == null) {
            loadingSummary = false
            return@LaunchedEffect
        }
        loadingSummary = true
        try {
            summaryJson = request("GET", "/api/sessions/${saved.sessionId}/summary", null)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline or summary not ready — fall back cleanly to local working set totals.
        } finally {
            loadingSummary = false
        }
    }

    val recap: WorkoutRecap? = remember(summaryJson, saved.session, visibleSets) {
        val summary = summaryJson ?: return@remember null
        val session = saved.session ?: return@remember null
        runCatching { workoutRecap(summary, session, visibleSets) }.getOrNull()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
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
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (discarded) "WORKOUT DISCARDED" else "WORKOUT COMPLETED",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 1.6.sp,
                        color = if (discarded) heroColors.muted else heroColors.done,
                        modifier = Modifier.semantics { heading() },
                    )
                    Text(
                        text = workoutName,
                        fontFamily = displayFace,
                        fontSize = 40.sp,
                        lineHeight = 42.sp,
                        color = heroColors.text,
                    )
                    Text(
                        text = date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                        style = MaterialTheme.typography.bodyMedium,
                        color = heroColors.muted,
                    )
                }
            }
        }

        if (!discarded) {
            if (loadingSummary) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.padding(horizontal = 4.dp),
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.accent)
                    Text("Loading workout summary…", style = MaterialTheme.typography.bodySmall, color = colors.muted)
                }
            }

            if (recap != null) {
                if (recap.stats.isNotEmpty()) {
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            recap.stats.chunked(2).forEach { pair ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    pair.forEach { stat ->
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(
                                                text = stat.label.uppercase(),
                                                fontSize = 11.sp,
                                                fontWeight = FontWeight.Bold,
                                                letterSpacing = 1.2.sp,
                                                color = colors.muted,
                                            )
                                            Text(
                                                text = stat.value,
                                                fontFamily = numberFace,
                                                fontSize = 22.sp,
                                                color = colors.text,
                                            )
                                        }
                                    }
                                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                                }
                            }
                        }
                    }
                }

                if (recap.records.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SectionKicker("Personal records", modifier = Modifier.padding(horizontal = 4.dp))
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.fillMaxWidth()) {
                                recap.records.forEachIndexed { idx, record ->
                                    if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(32.dp)
                                                .clip(RoundedCornerShape(9.dp))
                                                .background(colors.signal.copy(alpha = 0.14f)),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            TrainingGlyph(TrainingIcon.STAR, size = 18.dp, tint = colors.signal)
                                        }
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(record.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                            Text(
                                                text = record.label,
                                                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                                color = colors.signal,
                                                fontWeight = FontWeight.SemiBold,
                                            )
                                            record.previous?.let {
                                                Text(it, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (recap.cohorts.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SectionKicker("Summary by exercise", modifier = Modifier.padding(horizontal = 4.dp))
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.fillMaxWidth()) {
                                recap.cohorts.forEachIndexed { idx, cohort ->
                                    if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(cohort.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                            Text(
                                                text = cohort.label,
                                                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                                color = colors.muted,
                                            )
                                        }
                                        cohort.setCount?.let { count ->
                                            Text(
                                                text = if (count == 1L) "1 set" else "$count sets",
                                                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                                                color = colors.muted,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (recap.targetDifferences.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        SectionKicker("Target notes", modifier = Modifier.padding(horizontal = 4.dp))
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                recap.targetDifferences.forEach { diff ->
                                    Text(diff, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                                }
                            }
                        }
                    }
                }
            } else {
                // Local fallback totals when offline or before summary arrives
                val working = visibleSets.filter { !it.flag("is_warmup") }
                val reps = working.filter { !it.flag("is_timed") }.sumOf { it.long("reps") ?: 0L }
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("WORKING SETS", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                            Text(working.size.toString(), fontFamily = numberFace, fontSize = 24.sp, color = colors.text)
                        }
                        if (reps > 0) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("REPS", fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = colors.muted)
                                Text(reps.toString(), fontFamily = numberFace, fontSize = 24.sp, color = colors.text)
                            }
                        }
                    }
                }
            }
        }

        SignalPillButton(
            onClick = onDone,
            modifier = Modifier.fillMaxWidth().height(52.dp),
        ) {
            Text("Done", fontWeight = FontWeight.Bold, fontSize = 16.sp)
        }
    }
}
