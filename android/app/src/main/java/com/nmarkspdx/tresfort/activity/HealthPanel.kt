package com.nmarkspdx.tresfort.activity

import android.app.Activity
import android.os.Bundle
import android.widget.TextView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.contracts.ExerciseRouteRequestContract
import androidx.health.connect.client.records.ExerciseRouteResult
import androidx.health.connect.client.records.ExerciseSessionRecord
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.MemberAccess
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TrainingGlyph
import com.nmarkspdx.tresfort.TrainingIcon
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.numberFace
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private const val HEALTH_USE = "Import activity sends workouts and measured statistics from the last 30 days to your signed-in Très Fort account. Imported workouts are visible to any AI coach you connect. The group sharing setting applies to both Health Connect and Apple Health. You choose individual routes to add, and only you can view them. Weight is displayed on this device."

class HealthPermissionsActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "Très Fort and Health Connect"
        val padding = (24 * resources.displayMetrics.density).toInt()
        setContentView(TextView(this).apply {
            setPadding(padding, padding, padding, padding)
            textSize = 18f
            text = "$HEALTH_USE\n\nYou can change permissions in Health Connect at any time.\n\nPrivacy policy: https://tresfort.app/privacy"
            android.text.util.Linkify.addLinks(this, android.text.util.Linkify.WEB_URLS)
        })
    }
}

@Composable
internal fun HealthPanel(access: MemberAccess, refresh: suspend () -> Unit) {
    val colors = TresFortTheme.colors
    val context = LocalContext.current
    val status = HealthConnectClient.getSdkStatus(context)
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var sharing by remember { mutableStateOf<Boolean?>(null) }
    var choices by remember { mutableStateOf(emptyList<RouteChoice>()) }
    var selectedRoute by rememberSaveable(access.accountId) { mutableStateOf<String?>(null) }
    var selectedAccount by rememberSaveable { mutableStateOf<String?>(null) }
    var weight by remember { mutableStateOf<Double?>(null) }

    fun runAction(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                message = e.message ?: "Couldn’t read Health Connect. Try again."
            } finally {
                busy = false
            }
        }
    }

    val permissions = rememberLauncherForActivityResult(PermissionController.createRequestPermissionResultContract()) {
        message = if (it.isEmpty()) "No permissions were granted. You can manage them in Health Connect." else "Permissions updated."
    }
    val consent = rememberLauncherForActivityResult(ExerciseRouteRequestContract()) { route ->
        val id = selectedRoute
        val matches = selectedAccount == access.accountId
        selectedRoute = null
        selectedAccount = null
        if (matches && route != null && id != null) runAction {
            storeRoute(access, id, route)
            choices = choices.filter { it.remoteId != id }
            message = "Route added."
        }
    }

    var preferenceAttempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(access, preferenceAttempt) {
        try {
            val me = access.request("GET", "/api/me").jsonObject
            sharing = (me["health"] as? JsonObject)?.get("sharing_in_group")?.jsonPrimitive?.booleanOrNull
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            message = "Couldn’t load your sharing preference."
        }
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            SectionKicker("Device sync", modifier = Modifier.padding(horizontal = 4.dp))
            Text(
                text = "HEALTH CONNECT",
                fontFamily = displayFace,
                fontSize = 36.sp,
                lineHeight = 38.sp,
                color = colors.text,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }

        if (status != HealthConnectClient.SDK_AVAILABLE) {
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = if (status == HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED) {
                        "Install or update Health Connect to import workouts."
                    } else {
                        "Health Connect is unavailable on this device."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.muted,
                    modifier = Modifier.padding(16.dp),
                )
            }
            return@Column
        }

        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(HEALTH_USE, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                if (sharing == null && message != null) {
                    TextButton(onClick = { preferenceAttempt++ }) {
                        Text("Retry sharing preference", color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                }
                sharing?.let { current ->
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "Share health workouts with my groups",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.text,
                            )
                            Text(
                                text = "Applies to Health Connect and Apple Health.",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.muted,
                            )
                        }
                        Switch(
                            checked = current,
                            enabled = !busy,
                            onCheckedChange = { enable ->
                                runAction {
                                    access.request("PATCH", "/api/me/health-sharing", buildJsonObject { put("enabled", enable) })
                                    sharing = enable
                                }
                            },
                        )
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SignalPillButton(
                onClick = {
                    runAction {
                        val result = importRecentWorkouts(context, access) { message = "Processed $it workouts…" }
                        choices = result.routes
                        message = "Processed ${result.count} workouts."
                        refresh()
                    }
                },
                enabled = !busy && sharing != null,
                modifier = Modifier.fillMaxWidth().height(50.dp),
            ) {
                Text(if (busy) "Working…" else "Import last 30 days", fontWeight = FontWeight.Bold)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = { permissions.launch(workoutPermissions) },
                    enabled = !busy,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.surface2),
                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 46.dp),
                ) {
                    Text("Permissions", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
                OutlinedButton(
                    onClick = {
                        runAction {
                            val client = HealthConnectClient.getOrCreate(context)
                            if (weightPermission !in client.permissionController.getGrantedPermissions()) {
                                permissions.launch(setOf(weightPermission))
                            } else {
                                weight = latestWeightKg(context)
                                if (weight == null) message = "No recent weight readings."
                            }
                        }
                    },
                    enabled = !busy,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, colors.surface2),
                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 46.dp),
                ) {
                    Text("Latest weight", color = colors.accent, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        weight?.let { kg ->
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        SectionKicker("On-device weight")
                        Text("Not uploaded to Très Fort", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                    }
                    Text(
                        text = String.format(Locale.getDefault(), "%.1f kg", kg),
                        fontFamily = numberFace,
                        fontSize = 24.sp,
                        color = colors.text,
                    )
                }
            }
        }

        message?.let { note ->
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = note,
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.accent,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.padding(14.dp),
                )
            }
        }

        if (choices.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionKicker("Optional private routes", modifier = Modifier.padding(horizontal = 4.dp))
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        choices.forEachIndexed { idx, choice ->
                            if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = !busy && selectedRoute == null) {
                                        runAction {
                                            val client = HealthConnectClient.getOrCreate(context)
                                            val record = client.readRecord(ExerciseSessionRecord::class, choice.recordId).record
                                            when (val data = record.exerciseRouteResult) {
                                                is ExerciseRouteResult.Data -> {
                                                    storeRoute(access, choice.remoteId, data.exerciseRoute)
                                                    choices = choices.filter { it != choice }
                                                    message = "Route added."
                                                }
                                                is ExerciseRouteResult.ConsentRequired -> {
                                                    selectedAccount = access.accountId
                                                    selectedRoute = choice.remoteId
                                                    consent.launch(choice.recordId)
                                                }
                                                else -> message = "This workout has no route."
                                            }
                                        }
                                    }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                TrainingGlyph(TrainingIcon.RUN, size = 18.dp, tint = colors.accent)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = "Add private route",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.text,
                                    )
                                    Text(choice.label, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                                }
                                TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 18.dp, tint = colors.dim)
                            }
                        }
                    }
                }
            }
        }
    }
}
