package com.nmarkspdx.tresfort.plan

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.numberFace
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun WorkoutEditor(
    workout: JsonObject,
    version: Int,
    busy: Boolean,
    loadCatalog: suspend () -> List<JsonObject>,
    save: (String, JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    val workoutId = workout.txt("id").orEmpty()
    val path = "/api/workouts/$workoutId"
    var name by remember { mutableStateOf(workout.txt("name").orEmpty()) }
    var notes by remember { mutableStateOf(workout.txt("notes").orEmpty()) }
    var editing by remember { mutableStateOf<String?>(null) }
    var showAddSheet by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    var groupEditorTarget by remember { mutableStateOf<ExerciseDisplayBlock.Grouped?>(null) }
    var creatingGroup by remember { mutableStateOf(false) }

    val exercises = remember(workout) { workout.rows("exercises") }
    val blocks = remember(exercises) { partitionExerciseBlocks(exercises) }
    val ungroupedSlots = remember(exercises) { exercises.filter { it.txt("group_id") == null } }

    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            containerColor = colors.surface,
            title = { Text("Delete this workout?", fontWeight = FontWeight.Bold, color = colors.text) },
            text = {
                Text(
                    text = "${workout.txt("name") ?: "This workout"} will be removed from your library and schedule. Completed workout history is preserved.",
                    color = colors.muted,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        showDeleteDialog = false
                        save("Delete workout", planWrite("DELETE", "$path?expected_version=$version"))
                    },
                ) {
                    Text("Delete", color = colors.danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) { Text("Cancel", color = colors.accent) }
            },
        )
    }

    if (showAddSheet) {
        CatalogAddSheet(
            load = loadCatalog,
            version = version,
            path = "$path/exercises",
            busy = busy,
            onDismiss = { showAddSheet = false },
            save = { title, op ->
                showAddSheet = false
                save(title, op)
            },
        )
    }

    val activeGroupTarget = groupEditorTarget
    if (creatingGroup || activeGroupTarget != null) {
        GroupAuthoringSheet(
            allExercises = exercises,
            existing = activeGroupTarget,
            version = version,
            workoutPath = path,
            busy = busy,
            onDismiss = {
                creatingGroup = false
                groupEditorTarget = null
            },
            save = { title, op ->
                creatingGroup = false
                groupEditorTarget = null
                save(title, op)
            },
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        // Workout metadata card (name, notes, save, delete)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker("Workout details", modifier = Modifier.padding(horizontal = 4.dp))
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        label = { Text("Workout name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = notes,
                        onValueChange = { notes = it },
                        label = { Text("Workout notes (optional)") },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val dirty = name.trim() != workout.txt("name").orEmpty() || notes != workout.txt("notes").orEmpty()
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TextButton(
                            enabled = !busy,
                            onClick = { showDeleteDialog = true },
                        ) {
                            Text("Delete workout", color = colors.danger, fontWeight = FontWeight.SemiBold)
                        }
                        SignalPillButton(
                            enabled = !busy && name.isNotBlank() && dirty,
                            onClick = {
                                save(
                                    "Edit workout",
                                    planWrite(
                                        "PATCH",
                                        path,
                                        buildJsonObject {
                                            put("name", name.trim())
                                            put("notes", notes)
                                            put("expected_version", version)
                                        },
                                    ),
                                )
                            },
                        ) {
                            Text("Save details", fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }

        // Exercises section (standalone + superset/circuit cards with Up/Down reorder)
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionKicker("Exercises (${exercises.size})")
                if (ungroupedSlots.size >= 2) {
                    Text(
                        text = "+ Superset",
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.accent,
                        modifier = Modifier
                            .clickable(enabled = !busy) { creatingGroup = true }
                            .padding(horizontal = 4.dp, vertical = 2.dp),
                    )
                }
            }

            if (blocks.isEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "No exercises yet. Add an exercise below, or keep this as a 0-exercise activity slot.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                        modifier = Modifier.padding(16.dp),
                    )
                }
            }

            blocks.forEachIndexed { blockIdx, block ->
                val upOrder = moveBlockTargetOrder(blocks, blockIdx, -1)
                val downOrder = moveBlockTargetOrder(blocks, blockIdx, +1)
                when (block) {
                    is ExerciseDisplayBlock.Standalone -> {
                        val row = block.slot
                        val id = block.id
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = row.txt("exercise_name") ?: "Exercise",
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.text,
                                        )
                                        Text(
                                            text = slotSummaryLine(row),
                                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                            color = colors.muted,
                                        )
                                    }
                                    ReorderControls(
                                        canMoveUp = upOrder != null && !busy,
                                        canMoveDown = downOrder != null && !busy,
                                        onUp = {
                                            upOrder?.let { target ->
                                                save(
                                                    "Reorder exercise",
                                                    planWrite(
                                                        "PATCH",
                                                        "$path/exercises/$id",
                                                        buildJsonObject {
                                                            put("order_index", target)
                                                            put("expected_version", version)
                                                        },
                                                    ),
                                                )
                                            }
                                        },
                                        onDown = {
                                            downOrder?.let { target ->
                                                save(
                                                    "Reorder exercise",
                                                    planWrite(
                                                        "PATCH",
                                                        "$path/exercises/$id",
                                                        buildJsonObject {
                                                            put("order_index", target)
                                                            put("expected_version", version)
                                                        },
                                                    ),
                                                )
                                            }
                                        },
                                    )
                                }
                                if (editing == id) {
                                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                    SlotFields(row, null, version, "$path/exercises/$id", busy, save)
                                    TextButton(onClick = { editing = null }) {
                                        Text("Close editor", color = colors.muted)
                                    }
                                } else {
                                    TextButton(onClick = { editing = id }) {
                                        Text("Edit prescription", color = colors.accent, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        }
                    }

                    is ExerciseDisplayBlock.Grouped -> {
                        LookCCard(modifier = Modifier.fillMaxWidth()) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Surface(shape = CircleShape, color = colors.accent.copy(alpha = 0.14f)) {
                                            Text(
                                                text = "${block.kindLabel.uppercase()} · ${block.sets} ROUNDS · ${block.roundRest}s REST",
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.Bold,
                                                letterSpacing = 1.1.sp,
                                                color = colors.accent,
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                            )
                                        }
                                        if (block.transitionRest > 0) {
                                            Text(
                                                text = "${block.transitionRest}s between exercises",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.muted,
                                            )
                                        }
                                    }
                                    ReorderControls(
                                        canMoveUp = upOrder != null && !busy,
                                        canMoveDown = downOrder != null && !busy,
                                        onUp = {
                                            upOrder?.let { target ->
                                                save(
                                                    "Reorder ${block.kindLabel.lowercase()}",
                                                    planWrite(
                                                        "PUT",
                                                        "$path/groups",
                                                        buildJsonObject {
                                                            put("group_id", block.groupId)
                                                            put("exercises", JsonArray(block.memberIds.map(::JsonPrimitive)))
                                                            put("round_rest", block.roundRest)
                                                            put("transition_rest", block.transitionRest)
                                                            put("target_sets", block.sets)
                                                            put("order_index", target)
                                                            put("expected_version", version)
                                                        },
                                                    ),
                                                )
                                            }
                                        },
                                        onDown = {
                                            downOrder?.let { target ->
                                                save(
                                                    "Reorder ${block.kindLabel.lowercase()}",
                                                    planWrite(
                                                        "PUT",
                                                        "$path/groups",
                                                        buildJsonObject {
                                                            put("group_id", block.groupId)
                                                            put("exercises", JsonArray(block.memberIds.map(::JsonPrimitive)))
                                                            put("round_rest", block.roundRest)
                                                            put("transition_rest", block.transitionRest)
                                                            put("target_sets", block.sets)
                                                            put("order_index", target)
                                                            put("expected_version", version)
                                                        },
                                                    ),
                                                )
                                            }
                                        },
                                    )
                                }

                                block.members.forEachIndexed { mIdx, row ->
                                    val id = row.txt("id") ?: return@forEachIndexed
                                    if (mIdx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Column(Modifier.weight(1f)) {
                                                Text(
                                                    text = "${('A' + mIdx)}. ${row.txt("exercise_name") ?: "Exercise"}",
                                                    style = MaterialTheme.typography.titleSmall,
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = colors.text,
                                                )
                                                Text(
                                                    text = slotSummaryLine(row),
                                                    style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                                    color = colors.muted,
                                                )
                                            }
                                            TextButton(onClick = { editing = if (editing == id) null else id }) {
                                                Text(
                                                    text = if (editing == id) "Close" else "Edit",
                                                    color = colors.accent,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                        if (editing == id) {
                                            SlotFields(row, null, version, "$path/exercises/$id", busy, save)
                                        }
                                    }
                                }

                                HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    TextButton(enabled = !busy, onClick = { groupEditorTarget = block }) {
                                        Text("Edit group", color = colors.accent, fontWeight = FontWeight.SemiBold)
                                    }
                                    TextButton(
                                        enabled = !busy,
                                        onClick = {
                                            save(
                                                "Ungroup exercises",
                                                planWrite(
                                                    "PUT",
                                                    "$path/groups",
                                                    buildJsonObject {
                                                        put("group_id", block.groupId)
                                                        put("exercises", JsonArray(emptyList()))
                                                        put("expected_version", version)
                                                    },
                                                ),
                                            )
                                        },
                                    ) {
                                        Text("Ungroup", color = colors.muted)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            OutlinedButton(
                enabled = !busy,
                onClick = { showAddSheet = true },
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, colors.surface2),
                colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surface),
                modifier = Modifier.fillMaxWidth().height(48.dp),
            ) {
                Text("+ Add exercise", color = colors.accent, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

private fun slotSummaryLine(row: JsonObject): String {
    val parts = buildList {
        row.txt("target_sets")?.let { add("$it sets") }
        val dur = row.txt("target_duration_s")?.toIntOrNull()
        if (dur != null) {
            add("${dur}s")
        } else {
            val reps = row.txt("target_reps")
            val max = row.txt("target_reps_max")
            if (reps != null) add(if (max != null) "$reps–$max reps" else "$reps reps")
        }
        val weight = row.txt("target_weight")?.toDoubleOrNull()
        if (weight != null && weight != 0.0) {
            val unit = row.txt("target_weight_unit") ?: "lb"
            val formatted = if (weight % 1.0 == 0.0) weight.toInt().toString() else weight.toString()
            add("$formatted $unit")
        }
        if (row.txt("is_warmup") in setOf("1", "true")) add("Warm-up")
    }
    return parts.joinToString(" · ").ifEmpty { "Tap Edit to configure" }
}

@Composable
private fun ReorderControls(
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onUp: () -> Unit,
    onDown: () -> Unit,
) {
    val colors = TresFortTheme.colors
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Surface(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(8.dp))
                .clickable(enabled = canMoveUp, onClick = onUp),
            shape = RoundedCornerShape(8.dp),
            color = colors.bg,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text("↑", fontFamily = numberFace, fontSize = 14.sp, color = if (canMoveUp) colors.accent else colors.dim)
            }
        }
        Surface(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(8.dp))
                .clickable(enabled = canMoveDown, onClick = onDown),
            shape = RoundedCornerShape(8.dp),
            color = colors.bg,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text("↓", fontFamily = numberFace, fontSize = 14.sp, color = if (canMoveDown) colors.accent else colors.dim)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GroupAuthoringSheet(
    allExercises: List<JsonObject>,
    existing: ExerciseDisplayBlock.Grouped?,
    version: Int,
    workoutPath: String,
    busy: Boolean,
    onDismiss: () -> Unit,
    save: (String, JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    val eligible = remember(allExercises, existing) {
        allExercises
            .sortedBy { it.txt("order_index")?.toIntOrNull() ?: Int.MAX_VALUE }
            .filter { slot ->
                val gid = slot.txt("group_id")
                gid == null || gid == existing?.groupId
            }
    }
    var selectedIds by remember(existing) {
        mutableStateOf(existing?.memberIds ?: emptyList())
    }
    var setsText by remember(existing) { mutableStateOf((existing?.sets ?: 3).toString()) }
    var roundRestText by remember(existing) { mutableStateOf((existing?.roundRest ?: 90).toString()) }
    var transitionText by remember(existing) { mutableStateOf((existing?.transitionRest ?: 0).toString()) }

    val sets = setsText.trim().toIntOrNull()?.takeIf { it > 0 }
    val roundRest = roundRestText.trim().toIntOrNull()?.takeIf { it >= 0 }
    val transition = transitionText.trim().toIntOrNull()?.takeIf { it >= 0 }
    val canSave = !busy && selectedIds.size >= 2 && sets != null && roundRest != null && transition != null

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = if (existing == null) "CREATE SUPERSET / CIRCUIT" else "EDIT GROUP",
                fontFamily = displayFace,
                fontSize = 28.sp,
                color = colors.text,
            )
            Text(
                text = "Select 2 or more exercises to alternate in rounds.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
            )
            LazyColumn(
                modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp),
            ) {
                items(eligible, key = { it.txt("id").orEmpty() }) { slot ->
                    val id = slot.txt("id") ?: return@items
                    val checked = id in selectedIds
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                selectedIds = if (checked) selectedIds - id else selectedIds + id
                            }
                            .padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Checkbox(
                            checked = checked,
                            onCheckedChange = {
                                selectedIds = if (checked) selectedIds - id else selectedIds + id
                            },
                        )
                        Text(
                            text = slot.txt("exercise_name") ?: "Exercise",
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.text,
                            modifier = Modifier.weight(1f),
                        )
                        if (checked) {
                            val order = selectedIds.indexOf(id)
                            Text(
                                text = "${('A' + order)}",
                                fontFamily = numberFace,
                                fontSize = 14.sp,
                                color = colors.accent,
                            )
                        }
                    }
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = setsText,
                    onValueChange = { setsText = it },
                    label = { Text("Rounds") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    value = roundRestText,
                    onValueChange = { roundRestText = it },
                    label = { Text("Round rest (s)") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    value = transitionText,
                    onValueChange = { transitionText = it },
                    label = { Text("Switch (s)") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                )
            }

            SignalPillButton(
                enabled = canSave,
                modifier = Modifier.fillMaxWidth().height(50.dp),
                onClick = {
                    val gid = existing?.groupId ?: UUID.randomUUID().toString()
                    val orderTarget = newGroupTargetOrder(allExercises, selectedIds)
                    val body = buildJsonObject {
                        put("group_id", gid)
                        put("exercises", JsonArray(selectedIds.map(::JsonPrimitive)))
                        put("round_rest", requireNotNull(roundRest))
                        put("transition_rest", requireNotNull(transition))
                        put("target_sets", requireNotNull(sets))
                        put("order_index", orderTarget)
                        put("expected_version", version)
                    }
                    save("Save exercise group", planWrite("PUT", "$workoutPath/groups", body))
                },
            ) {
                Text(if (selectedIds.size == 2) "Save superset" else "Save group", fontWeight = FontWeight.Bold)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CatalogAddSheet(
    load: suspend () -> List<JsonObject>,
    version: Int,
    path: String,
    busy: Boolean,
    onDismiss: () -> Unit,
    save: (String, JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    var catalog by remember { mutableStateOf<List<JsonObject>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<JsonObject?>(null) }

    LaunchedEffect(attempt) {
        try {
            failed = false
            catalog = load()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.85f)
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = if (selected == null) "ADD EXERCISE" else selected?.txt("name")?.uppercase().orEmpty(),
                fontFamily = displayFace,
                fontSize = 28.sp,
                color = colors.text,
            )
            when {
                failed -> TextButton(onClick = { attempt++ }) {
                    Text("Retry loading exercises", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
                catalog == null -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = colors.accent)
                }
                selected == null -> {
                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it },
                        label = { Text("Search exercises") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val needle = query.trim()
                    val matches = remember(catalog, needle) {
                        catalog.orEmpty().filter { item ->
                            needle.isEmpty() || listOf("name", "aliases").any {
                                item.txt(it)?.contains(needle, ignoreCase = true) == true
                            }
                        }
                    }
                    LazyColumn(modifier = Modifier.weight(1f)) {
                        items(matches.take(50), key = { it.txt("id").orEmpty() }) { item ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { selected = item }
                                    .padding(vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = item.txt("name").orEmpty(),
                                    style = MaterialTheme.typography.titleSmall,
                                    color = colors.text,
                                    modifier = Modifier.weight(1f),
                                )
                                item.txt("modality")?.let { mod ->
                                    Text(mod, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                }
                            }
                            HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                        }
                        if (matches.isEmpty()) {
                            item {
                                Text("No matching exercises.", style = MaterialTheme.typography.bodySmall, color = colors.muted, modifier = Modifier.padding(vertical = 16.dp))
                            }
                        }
                    }
                }
                else -> {
                    TextButton(onClick = { selected = null }) {
                        Text("← Choose a different exercise", color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                    LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        item {
                            key(selected?.txt("id")) {
                                SlotFields(null, selected, version, path, busy, save)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SlotFields(
    slot: JsonObject?,
    exercise: JsonObject?,
    version: Int,
    path: String,
    busy: Boolean,
    save: (String, JsonObject) -> Unit,
) {
    val colors = TresFortTheme.colors
    val modality = slot?.txt("exercise_modality") ?: exercise?.txt("modality").orEmpty()
    val cardio = modality == "cardio"
    val requiresTime = cardio || modality == "timed"
    val grouped = slot?.txt("group_id") != null
    var sets by remember { mutableStateOf(slot?.txt("target_sets") ?: if (cardio) "1" else "3") }
    var reps by remember { mutableStateOf(slot?.txt("target_reps") ?: if (cardio) "1" else "8") }
    var maxReps by remember { mutableStateOf(slot?.txt("target_reps_max").orEmpty()) }
    var rpe by remember { mutableStateOf(slot?.txt("target_rpe").orEmpty()) }
    var timed by remember { mutableStateOf(requiresTime || slot?.txt("target_duration_s") != null) }
    var duration by remember {
        mutableStateOf(
            slot?.txt("target_duration_s")
                ?: if (modality == "timed") slot?.txt("target_reps") ?: "30" else if (cardio) "600" else "30",
        )
    }
    var rest by remember { mutableStateOf(slot?.txt("rest_seconds") ?: "90") }
    var load by remember { mutableStateOf(SlotLoad(slot?.txt("target_weight").orEmpty(), slot?.txt("target_weight_unit") ?: "lb")) }
    var cues by remember { mutableStateOf(slot?.txt("cues").orEmpty()) }
    var warm by remember { mutableStateOf(slot?.txt("is_warmup") in listOf("1", "true")) }
    var remove by remember { mutableStateOf(false) }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (!requiresTime) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("Reps" to false, "Time" to true).forEach { (label, isTime) ->
                    val active = timed == isTime
                    Surface(
                        modifier = Modifier.clip(CircleShape).clickable { timed = isTime },
                        shape = CircleShape,
                        color = if (active) colors.accent else colors.bg,
                        border = if (active) null else BorderStroke(1.dp, colors.surface2),
                    ) {
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = if (active) colors.onAccent else colors.text,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                        )
                    }
                }
            }
        }
        if (!cardio && !grouped) {
            OutlinedTextField(
                value = sets,
                onValueChange = { sets = it },
                label = { Text("Sets") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (timed) {
            OutlinedTextField(
                value = duration,
                onValueChange = { duration = it },
                label = { Text("Duration (seconds)") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = reps,
                    onValueChange = { reps = it },
                    modifier = Modifier.weight(1f),
                    label = { Text("Reps") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
                OutlinedTextField(
                    value = maxReps,
                    onValueChange = { maxReps = it },
                    modifier = Modifier.weight(1f),
                    label = { Text("Max reps") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
            }
        }
        if (!cardio || load.raw.isNotBlank() || rpe.isNotBlank()) {
            OutlinedTextField(
                value = rpe,
                onValueChange = { rpe = it },
                label = { Text("Target RPE") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = load.text,
                    onValueChange = { load = SlotLoad(it, load.unit) },
                    modifier = Modifier.weight(1f),
                    label = { Text("Load") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    listOf("lb", "kg").forEach { unit ->
                        val active = load.unit == unit
                        Surface(
                            modifier = Modifier.clip(RoundedCornerShape(10.dp)).clickable {
                                if (load.raw.isBlank() || load.value != null) load = load.copy(unit = unit)
                            },
                            shape = RoundedCornerShape(10.dp),
                            color = if (active) colors.accent else colors.bg,
                            border = if (active) null else BorderStroke(1.dp, colors.surface2),
                        ) {
                            Text(
                                text = unit,
                                fontFamily = numberFace,
                                fontSize = 13.sp,
                                color = if (active) colors.onAccent else colors.text,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
                            )
                        }
                    }
                }
            }
            if (!load.valid(modality)) {
                Text("Enter a valid load for this exercise.", style = MaterialTheme.typography.labelSmall, color = colors.danger)
            }
        }
        if (!grouped) {
            OutlinedTextField(
                value = rest,
                onValueChange = { rest = it },
                label = { Text("Rest (seconds)") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        OutlinedTextField(
            value = cues,
            onValueChange = { cues = it },
            label = { Text("Cues (optional)") },
            modifier = Modifier.fillMaxWidth(),
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = warm, onCheckedChange = { warm = it })
            Text("Warm-up slot", style = MaterialTheme.typography.bodyMedium, color = colors.text)
        }
        val draft = SlotDraft(sets, reps, maxReps, rpe, rest, duration, timed, load, cues, warm)
        val original = remember { draft.fields(modality, grouped) }
        val fields = draft.fields(modality, grouped)?.filter { (key, value) -> slot == null || original?.get(key) != value }
        SignalPillButton(
            enabled = !busy && !fields.isNullOrEmpty(),
            modifier = Modifier.fillMaxWidth().height(48.dp),
            onClick = {
                val body = buildJsonObject {
                    requireNotNull(fields).forEach { (key, value) -> put(key, value) }
                    if (slot == null) put("exercise", requireNotNull(exercise?.txt("id")))
                    put("expected_version", version)
                }
                save("Save exercise", planWrite(if (slot == null) "POST" else "PATCH", path, body))
            },
        ) {
            Text("Save exercise", fontWeight = FontWeight.Bold)
        }
        if (slot != null) {
            if (slot.txt("exercise_id") == "ex_outdoor_run") {
                HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                RunStepEditor(slot, version, path, busy, save)
            }
            TextButton(enabled = !busy, onClick = { remove = true }) {
                Text("Remove exercise", color = colors.danger)
            }
            if (remove) {
                AlertDialog(
                    onDismissRequest = { remove = false },
                    containerColor = colors.surface,
                    title = { Text("Remove this exercise?", fontWeight = FontWeight.Bold, color = colors.text) },
                    text = { Text("Previously logged sets remain in your history.", color = colors.muted) },
                    confirmButton = {
                        TextButton(
                            onClick = {
                                remove = false
                                save("Remove exercise", planWrite("DELETE", "$path?expected_version=$version"))
                            },
                        ) { Text("Remove", color = colors.danger, fontWeight = FontWeight.Bold) }
                    },
                    dismissButton = { TextButton(onClick = { remove = false }) { Text("Cancel", color = colors.accent) } },
                )
            }
        }
    }
}

@Composable
private fun Choice(value: String, items: List<String>, label: String, onChoose: (String) -> Unit) {
    val colors = TresFortTheme.colors
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(
            onClick = { open = true },
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, colors.surface2),
        ) {
            Text("$label · $value", color = colors.text)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            items.forEach { DropdownMenuItem(text = { Text(it) }, onClick = { open = false; onChoose(it) }) }
        }
    }
}

@Composable
private fun RunStepEditor(slot: JsonObject, version: Int, path: String, busy: Boolean, save: (String, JsonObject) -> Unit) {
    val colors = TresFortTheme.colors
    var items by remember { mutableStateOf((slot.txt("run_steps")?.let { Json.parseToJsonElement(it) } as? JsonArray)?.toList().orEmpty()) }
    var repeatCount by remember { mutableStateOf("2") }
    var groupSize by remember { mutableStateOf("2") }
    var kind by remember { mutableStateOf("work") }
    var measure by remember { mutableStateOf("seconds") }
    var amount by remember { mutableStateOf("60") }
    var target by remember { mutableStateOf("none") }
    var lower by remember { mutableStateOf("") }
    var upper by remember { mutableStateOf("") }

    fun name(step: JsonObject): String {
        val distance = step.txt("distance_m")
        val goal = step["target"] as? JsonObject
        val range = when (goal?.txt("type")) {
            "heart_rate" -> " · " + goal.txt("min_bpm") + "–" + goal.txt("max_bpm") + " bpm"
            "pace" -> " · " + goal.txt("fastest_s_per_km") + "–" + goal.txt("slowest_s_per_km") + " s/km"
            else -> ""
        }
        return (step.txt("kind") ?: "Step") + " · " + (distance?.let { "$it m" } ?: (step.txt("duration_s") + " s")) + range
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionKicker("Planned run steps")
        items.forEachIndexed { i, el ->
            val obj = el.jsonObject
            Row(verticalAlignment = Alignment.CenterVertically) {
                val desc = if (obj["repeat"] != null) obj.txt("repeat") + "× " + obj.rows("steps").joinToString(", ") { name(it) } else name(obj)
                Text(desc, style = MaterialTheme.typography.bodySmall, color = colors.text, modifier = Modifier.weight(1f))
                TextButton(onClick = { if (i > 0) items = items.toMutableList().apply { add(i - 1, removeAt(i)) } }, enabled = i > 0) { Text("Up") }
                TextButton(onClick = { items = items.filterIndexed { j, _ -> j != i } }) { Text("Remove", color = colors.danger) }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Choice(kind, listOf("warmup", "work", "recovery", "cooldown"), "Step") { kind = it }
            Choice(measure, listOf("seconds", "meters"), "End") { measure = it }
        }
        OutlinedTextField(
            value = amount,
            onValueChange = { amount = it },
            label = { Text(measure) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            modifier = Modifier.fillMaxWidth(),
        )
        Choice(target, listOf("none", "pace", "heart rate"), "Target") { target = it }
        if (target != "none") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val units = if (target == "pace") "s/km" else "bpm"
                OutlinedTextField(lower, { lower = it }, Modifier.weight(1f), label = { Text("Low ($units)") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                OutlinedTextField(upper, { upper = it }, Modifier.weight(1f), label = { Text("High ($units)") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            }
        }
        val range = if (target == "pace") 120..1200 else 40..230
        val validGoal = target == "none" || ((lower.toIntOrNull() ?: -1) in range && (upper.toIntOrNull() ?: -1) in range && lower.toInt() <= upper.toInt())
        val validAmount = if (measure == "seconds") (amount.toIntOrNull() ?: 0) in 1..21600 else amount.replace(',', '.').toDoubleOrNull()?.let { it > 0 && it <= 100000 } == true
        fun expanded(list: List<JsonElement>) = list.sumOf {
            val o = it.jsonObject
            (o.txt("repeat")?.toIntOrNull() ?: 1) * (o.rows("steps").size.takeIf { n -> n > 0 } ?: 1)
        }
        TextButton(
            enabled = validGoal && validAmount && items.size < 50 && expanded(items) < 200,
            onClick = {
                items = items + buildJsonObject {
                    put("kind", kind)
                    if (measure == "seconds") put("duration_s", amount.toInt()) else put("distance_m", amount.replace(',', '.').toDouble())
                    if (target != "none") putJsonObject("target") {
                        val pace = target == "pace"
                        put("type", if (pace) "pace" else "heart_rate")
                        put(if (pace) "fastest_s_per_km" else "min_bpm", lower.toInt())
                        put(if (pace) "slowest_s_per_km" else "max_bpm", upper.toInt())
                    }
                }
            },
        ) { Text("+ Add step", color = colors.accent, fontWeight = FontWeight.SemiBold) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(groupSize, { groupSize = it }, Modifier.weight(1f), label = { Text("Last N steps") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            OutlinedTextField(repeatCount, { repeatCount = it }, Modifier.weight(1f), label = { Text("Repeats") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
        }
        val n = groupSize.toIntOrNull() ?: 0
        val times = repeatCount.toIntOrNull() ?: 0
        TextButton(
            enabled = n in 1..minOf(10, items.size) && times in 2..50 && items.takeLast(n.coerceIn(0, 10)).all { it.jsonObject["repeat"] == null } &&
                expanded(items) + n * (times - 1) <= 200,
            onClick = {
                items = items.dropLast(n) + buildJsonObject {
                    put("repeat", times)
                    put("steps", JsonArray(items.takeLast(n)))
                }
            },
        ) { Text("Group as repeat", color = colors.accent) }
        SignalPillButton(
            enabled = !busy,
            modifier = Modifier.fillMaxWidth().height(46.dp),
            onClick = {
                save(
                    "Update run steps",
                    planWrite(
                        "PATCH",
                        path,
                        buildJsonObject {
                            put("expected_version", version)
                            put("run_steps", if (items.isEmpty()) JsonNull else JsonArray(items))
                        },
                    ),
                )
            },
        ) { Text("Save run steps", fontWeight = FontWeight.Bold) }
    }
}
