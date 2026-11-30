package com.nmarkspdx.tresfort.activity

import android.net.Uri
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.*
import androidx.compose.runtime.*
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.core.*
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

@Composable
internal fun CompletedWorkout(item: ActivityItem, state: JsonObject, access: MemberAccess) {
    val id = item.id.removePrefix("session:")
    var tries by remember(id) { mutableIntStateOf(0) }
    var status by remember(id) { mutableStateOf("Loading workout summary…") }
    var recap by remember(id, state) { mutableStateOf<WorkoutRecap?>(null) }
    LaunchedEffect(access, id, tries, state) {
        try {
            val session = (state["sessions"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().first { it.str("id") == id }
            val sets = (state["sets"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            val result = access.request("GET", "/api/sessions/" + Uri.encode(id) + "/summary").jsonObject
            recap = workoutRecap(result, session, sets)
            status = ""
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { recap = null; status = "Couldn’t load this workout summary." }
    }
    Column {
        if (status.isNotEmpty()) {
            Text(status)
            if (status.startsWith("Couldn’t")) TextButton(onClick = { tries++ }) { Text("Retry summary") }
        }
        recap?.let { value ->
            value.stats.forEach { Text("${it.label}  ${it.value}") }
            if (value.records.isNotEmpty()) Text("Personal records", style = MaterialTheme.typography.titleMedium)
            for (record in value.records) {
                Text("${record.name}  ${record.label}")
                record.previous?.let { Text(it) }
            }
            if (value.cohorts.isNotEmpty()) Text("Working sets", style = MaterialTheme.typography.titleMedium)
            value.cohorts.forEach { Text("${it.name} · ${it.setCount ?: 0} sets · best ${it.label}") }
            if (value.targetDifferences.isNotEmpty()) Text("Changes from plan", style = MaterialTheme.typography.titleMedium)
            value.targetDifferences.forEach { Text(it) }
        }
    }
}
