package com.nmarkspdx.tresfort.activity

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.core.*
import com.nmarkspdx.tresfort.numberFace
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*

@Composable
internal fun CompletedWorkout(item: ActivityItem, state: JsonObject, access: MemberAccess) {
    val colors = TresFortTheme.colors
    val id = item.id.removePrefix("session:")
    var tries by remember(id) { mutableIntStateOf(0) }
    var loading by remember(id) { mutableStateOf(true) }
    var error by remember(id) { mutableStateOf<String?>(null) }
    var recap by remember(id, state) { mutableStateOf<WorkoutRecap?>(null) }

    LaunchedEffect(access, id, tries, state) {
        loading = true
        error = null
        try {
            val session = (state["sessions"] as? JsonArray).orEmpty()
                .filterIsInstance<JsonObject>()
                .firstOrNull { it.str("id") == id }
                ?: error("Session unavailable")
            val sets = (state["sets"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
            val result = access.request("GET", "/api/sessions/" + Uri.encode(id) + "/summary").jsonObject
            recap = workoutRecap(result, session, sets)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            recap = null
            error = "Couldn’t load this workout summary."
        } finally {
            loading = false
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (loading) {
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.accent)
                    Text("Loading workout summary…", style = MaterialTheme.typography.bodyMedium, color = colors.muted)
                }
            }
        }
        error?.let { message ->
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(message, style = MaterialTheme.typography.bodyMedium, color = colors.muted, modifier = Modifier.weight(1f))
                    TextButton(onClick = { tries++ }) {
                        Text("Retry", color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
        recap?.let { value ->
            if (value.stats.isNotEmpty()) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        value.stats.chunked(2).forEach { pair ->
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

            if (value.records.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Personal records", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            value.records.forEachIndexed { idx, record ->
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
                                        Text(
                                            text = record.name,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.text,
                                        )
                                        Text(
                                            text = record.label,
                                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.signal,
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

            if (value.cohorts.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Working sets", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            value.cohorts.forEachIndexed { idx, cohort ->
                                if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(
                                            text = cohort.name,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.text,
                                        )
                                        Text(
                                            text = "Best ${cohort.label}",
                                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                            color = colors.muted,
                                        )
                                    }
                                    val count = cohort.setCount ?: 0L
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

            if (value.targetDifferences.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Changes from plan", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            value.targetDifferences.forEach { diff ->
                                Text(diff, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                            }
                        }
                    }
                }
            }
        }
    }
}
