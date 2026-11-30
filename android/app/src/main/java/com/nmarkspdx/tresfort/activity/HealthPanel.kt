package com.nmarkspdx.tresfort.activity

import android.app.Activity
import android.os.Bundle
import android.widget.TextView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.contracts.ExerciseRouteRequestContract
import androidx.health.connect.client.records.ExerciseRouteResult
import androidx.health.connect.client.records.ExerciseSessionRecord
import com.nmarkspdx.tresfort.MemberAccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.Locale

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
            try { block() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { message = e.message ?: "Couldn’t read Health Connect. Try again." }
            finally { busy = false }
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
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { message = "Couldn’t load your sharing preference." }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Health Connect", style = MaterialTheme.typography.titleLarge)
        if (status != HealthConnectClient.SDK_AVAILABLE) {
            Text(if (status == HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED) "Install or update Health Connect to import workouts." else "Health Connect is unavailable on this device.")
            return@Column
        }
        Text(HEALTH_USE)
        if (sharing == null && message != null) TextButton(onClick = { preferenceAttempt++ }) { Text("Retry sharing preference") }
        sharing?.let { current ->
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Share health workouts with my groups", modifier = Modifier.weight(1f))
                Switch(checked = current, enabled = !busy, onCheckedChange = { enable -> runAction {
                    access.request("PATCH", "/api/me/health-sharing", buildJsonObject { put("enabled", enable) })
                    sharing = enable
                } })
            }
        }
        OutlinedButton(onClick = { permissions.launch(workoutPermissions) }, enabled = !busy) { Text("Choose workout permissions") }
        Button(onClick = { runAction {
            val result = importRecentWorkouts(context, access) { message = "Processed $it workouts…" }
            choices = result.routes
            message = "Processed ${result.count} workouts."
            refresh()
        } }, enabled = !busy && sharing != null) { Text("Import last 30 days") }
        OutlinedButton(onClick = { runAction {
            val client = HealthConnectClient.getOrCreate(context)
            if (weightPermission !in client.permissionController.getGrantedPermissions()) permissions.launch(setOf(weightPermission))
            else {
                weight = latestWeightKg(context)
                if (weight == null) message = "No recent weight readings."
            }
        } }, enabled = !busy) { Text("Show latest weight on this device") }
        weight?.let { Text(String.format(Locale.getDefault(), "%.1f kg", it)) }
        message?.let { Text(it) }
        for (choice in choices) {
            TextButton(onClick = { runAction {
                val client = HealthConnectClient.getOrCreate(context)
                val record = client.readRecord(ExerciseSessionRecord::class, choice.recordId).record
                when (val data = record.exerciseRouteResult) {
                    is ExerciseRouteResult.Data -> {
                        storeRoute(access, choice.remoteId, data.exerciseRoute)
                        choices = choices.filter { it != choice }
                        message = "Route added."
                    }
                    is ExerciseRouteResult.ConsentRequired -> {
                        selectedAccount = access.accountId; selectedRoute = choice.remoteId
                        consent.launch(choice.recordId)
                    }
                    else -> message = "This workout has no route."
                }
            } }, enabled = !busy && selectedRoute == null) { Text("Add private route · ${choice.label}") }
        }
    }
}
