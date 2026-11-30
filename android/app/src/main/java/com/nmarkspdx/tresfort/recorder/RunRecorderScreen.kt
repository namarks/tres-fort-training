package com.nmarkspdx.tresfort.recorder

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.*
import android.bluetooth.le.*
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelUuid
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private fun Context.allowed(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
private fun duration(ms: Long): String {
    val s = ms / 1000
    return if (s >= 3600) "%d:%02d:%02d".format(Locale.US, s / 3600, s % 3600 / 60, s % 60)
           else "%d:%02d".format(Locale.US, s / 60, s % 60)
}
private fun label(run: Run) = Instant.ofEpochMilli(run.start).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("MMM d, HH:mm"))
private fun distanceLabel(meters: Double) = "%.2f km".format(Locale.getDefault(), meters / 1000)

@Composable
fun RunRecorderScreen(
    accountId: String, plannedSteps: JsonElement?,
    upload: suspend (File, Map<String,String>) -> JsonObject, onSaved: () -> Unit
) {
    val permit = remember(accountId) { RunRecordingService.permit(accountId) }
    if (permit == null) {
        Text("Sign in again to open the recorder.")
    } else {
        key(accountId) { MemberRecorder(permit, plannedSteps, upload, onSaved) }
    }
}

@Composable
private fun MemberRecorder(
    permit: RunPermit, plannedSteps: JsonElement?,
    upload: suspend (File, Map<String,String>) -> JsonObject, onSaved: () -> Unit
) {
    val accountId = permit.owner
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember { RunStore.of(context) }
    val revision by store.revision.collectAsState()
    val live by RunRecordingService.active.collectAsState()
    val hr by RunRecordingService.bpm.collectAsState()
    val serverError by RunRecordingService.errors.collectAsState()
    var runs by remember { mutableStateOf<List<Run>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var auto by rememberSaveable { mutableStateOf(true) }
    var strap by rememberSaveable { mutableStateOf<String?>(null) }
    var strapName by rememberSaveable { mutableStateOf<String?>(null) }
    var showDevices by remember { mutableStateOf(false) }
    var delete by remember { mutableStateOf<Run?>(null) }
    var confirmStop by remember { mutableStateOf<Run?>(null) }
    var export by remember { mutableStateOf<Run?>(null) }
    var shareRoute by rememberSaveable { mutableStateOf(false) }
    var pendingLocation by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingHealth by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingRoute by rememberSaveable { mutableStateOf(false) }
    // The OS may return a permission result after a new login or a process restart.
    var locationGeneration by rememberSaveable { mutableStateOf<String?>(null) }
    var bluetoothGeneration by rememberSaveable { mutableStateOf<String?>(null) }
    var healthGeneration by rememberSaveable { mutableStateOf<String?>(null) }
    val parsedSteps = remember(plannedSteps) { runCatching { expandedSteps(plannedSteps) } }

    LaunchedEffect(revision) {
        try { runs = withContext(Dispatchers.IO) { store.list(accountId) } }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { error = "Your recordings couldn’t be opened." }
    }
    fun perform(block: suspend () -> Unit) {
        if (!busy) {
            busy = true
            error = null
            scope.launch {
                try { RunRecordingService.checkPermit(permit); block() }
                catch (e: CancellationException) { throw e }
                catch (_: Exception) { error = "Couldn’t finish that action. Your saved recording is available here." }
                finally { busy = false }
            }
        }
    }
    fun startOrResume(id: String) = perform {
        val row = withContext(Dispatchers.IO) {
            if (id == "new") {
                val new = Run.start(accountId, System.currentTimeMillis(), parsedSteps.getOrThrow(), auto, strap).paused(RunPhase.PAUSED)
                RunRecordingService.localWrite(permit) { store.create(new) }; new
            } else requireNotNull(store.get(accountId, id))
        }
        RunRecordingService.send(context, permit, row, RunRecordingService.RESUME)
    }
    val locationRequest = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val id = pendingLocation; pendingLocation = null
        if (locationGeneration == permit.generation) {
            if (id != null && context.allowed(Manifest.permission.ACCESS_FINE_LOCATION)) startOrResume(id)
            else error = "Allow precise location to record a GPS run."
        }
    }
    fun requestStart(id: String) {
        val perms = buildList {
            if (!context.allowed(Manifest.permission.ACCESS_FINE_LOCATION)) {
                add(Manifest.permission.ACCESS_FINE_LOCATION); add(Manifest.permission.ACCESS_COARSE_LOCATION)
            }
            if (Build.VERSION.SDK_INT >= 33 && !context.allowed(Manifest.permission.POST_NOTIFICATIONS)) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (perms.isEmpty()) startOrResume(id) else { locationGeneration = permit.generation; pendingLocation = id; locationRequest.launch(perms.toTypedArray()) }
    }
    val bluetoothRequest = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (bluetoothGeneration == permit.generation) {
            if (granted.values.all { it }) showDevices = true else error = "Bluetooth permission is needed to choose a strap."
        }
    }
    val healthRequest = rememberLauncherForActivityResult(PermissionController.createRequestPermissionResultContract()) { grants ->
        val id = pendingHealth; pendingHealth = null
        if (healthGeneration == permit.generation) {
            if (id != null && grants.isNotEmpty()) perform { exportRun(context,permit,id,pendingRoute) }
            else error = "Health Connect export was cancelled."
        }
    }
    val rows = runs.orEmpty()
    val current = rows.firstOrNull { it.phase != RunPhase.FINISHED }
    val attached = current != null && live == (accountId to current.id)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Record a run", style = MaterialTheme.typography.headlineMedium)
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        serverError?.takeIf { it.first == accountId }?.let { Text(it.second, color = MaterialTheme.colorScheme.error) }
        if (runs == null) {
            CircularProgressIndicator()
        } else if (current == null) {
            if (parsedSteps.isFailure) Text("The planned steps couldn’t be read.", color = MaterialTheme.colorScheme.error)
            parsedSteps.getOrNull()?.takeIf { it.isNotEmpty() }?.let { Text("${it.size} planned steps · ${it.first().instruction}") }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = auto, onCheckedChange = { auto = it }); Text("Pause automatically at stops")
            }
            OutlinedButton(onClick = {
                val required = if (Build.VERSION.SDK_INT >= 31) listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
                    else listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
                if (required.all { context.allowed(it) }) showDevices = true else { bluetoothGeneration = permit.generation; bluetoothRequest.launch(required.toTypedArray()) }
            }) { Text(strapName?.let { "Strap: $it" } ?: "Choose heart rate strap") }
            if (strap != null) TextButton(onClick = { strap = null; strapName = null }) { Text("Run without strap") }
            Button(enabled = !busy && parsedSteps.isSuccess && pendingLocation == null && live == null, onClick = { requestStart("new") }) { Text("Start run") }
        } else {
            val phase = when {
                !attached && current.phase == RunPhase.RECOVERY -> "Recovery interrupted"
                !attached -> "Ready to resume"
                current.phase == RunPhase.AUTO_PAUSED -> "Paused at a stop"
                current.phase == RunPhase.PAUSED -> "Paused"
                current.phase == RunPhase.RECOVERY -> "Measuring recovery heart rate"
                else -> "Recording"
            }
            Text(phase, style = MaterialTheme.typography.titleLarge)
            Text("${duration(current.movingMs)} · ${distanceLabel(current.meters)}", style = MaterialTheme.typography.headlineMedium)
            if (current.meters >= 10) Text("Average pace  ${duration((current.movingMs * 1000.0 / current.meters).toLong())} /km")
            if (attached && current.strap != null) Text(hr?.let { "Heart rate  $it bpm" } ?: "Waiting for strap")
            current.step?.let { Text("Step ${current.laps.size + 1} of ${current.steps.size} · ${it.instruction}") }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (current.phase != RunPhase.RECOVERY) {
                    val pause = attached && (current.phase == RunPhase.RUNNING || current.phase == RunPhase.AUTO_PAUSED)
                    Button(enabled = !busy, onClick = {
                        if (pause) perform { RunRecordingService.send(context, permit, current, RunRecordingService.PAUSE) }
                        else requestStart(current.id)
                    }) { Text(if (pause) "Pause" else "Resume") }
                }
                OutlinedButton(onClick = { confirmStop = current }, enabled = !busy) { Text(if (current.phase == RunPhase.RECOVERY) "Save now" else "Finish") }
            }
            if (attached && current.phase == RunPhase.RUNNING && current.step != null) {
                TextButton(onClick = { perform { RunRecordingService.send(context, permit, current, RunRecordingService.SKIP) } }) { Text("Skip step") }
            }
        }
        rows.filter { it.phase == RunPhase.FINISHED }.forEach { run ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    Text(label(run), style = MaterialTheme.typography.titleMedium)
                    Text("${duration(run.movingMs)} · ${distanceLabel(run.meters)}")
                    if (run.uploaded) Text("Saved to Très Fort") else Button(enabled = !busy && run.movingMs > 0, onClick = {
                        perform {
                            withContext(Dispatchers.IO) {
                                val file = File.createTempFile("run-${run.id}-", ".tcx", context.cacheDir)
                                try {
                                    val samples = store.points(accountId, run.id)
                                    writeTcx(file,run,samples)
                                    if (file.length() > 10L * 1024 * 1024) {
                                        val stride = (file.length() / (8L * 1024 * 1024)).toInt() + 1
                                        val reduced = samples.filterIndexed { i,p -> i % stride == 0 ||
                                            samples.getOrNull(i - 1)?.segment != p.segment || samples.getOrNull(i + 1)?.segment != p.segment }
                                        writeTcx(file,run,reduced)
                                    }
                                    RunRecordingService.checkPermit(permit)
                                    val result = upload(file,run.uploadFields())
                                    check(result["ok"]?.jsonPrimitive?.booleanOrNull == true && result["recording_id"]?.jsonPrimitive?.content == run.id)
                                    RunRecordingService.localWrite(permit) { store.mark(accountId, run.id, health = false) }
                                } finally { file.delete() }
                            }
                            onSaved()
                        }
                    }) { Text("Save to Très Fort") }
                    if (run.healthExported) Text("Saved to Health Connect")
                    else if (run.movingMs > 0 && HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE) {
                        if (run.healthPauses() != null) {
                            TextButton(enabled = !busy, onClick = { shareRoute = false; export = run }) { Text("Save to Health Connect") }
                        } else Text("This recording is missing pause times required by Health Connect. You can still save its moving time to Très Fort.")
                    }
                    TextButton(onClick = { delete = run }, enabled = !busy) { Text("Remove local copy") }
                }
            }
        }
    }
    if (showDevices) StrapChooser(onClose = { showDevices = false }, onChoose = { address,name ->
        strap = address; strapName = name; showDevices = false
    })
    confirmStop?.let { run -> AlertDialog(onDismissRequest = { confirmStop = null }, title = { Text(if (run.phase == RunPhase.RECOVERY) "Finish recovery now?" else "Finish this run?") },
        text = { Text("The recording will stay on this phone until you choose where to save it.") },
        confirmButton = { TextButton(onClick = { confirmStop = null; perform {
            if (live == (accountId to run.id)) RunRecordingService.send(context, permit, run, RunRecordingService.FINISH)
            else withContext(Dispatchers.IO) {
                val row = requireNotNull(store.get(accountId,run.id)); check(row.phase != RunPhase.FINISHED)
                val e = RunEngine(row,0)
                if (row.phase == RunPhase.RECOVERY) e.finishRecovery() else e.finish(0)
                RunRecordingService.localWrite(permit) { store.save(e.run) }
            }
        } }) { Text("Finish") } }, dismissButton = { TextButton(onClick = { confirmStop = null }) { Text("Keep going") } }) }
    delete?.let { run -> AlertDialog(onDismissRequest = { delete = null }, title = { Text("Remove this recording from the phone?") },
        text = { Text(if (run.uploaded) "Your run is saved to Très Fort." else "You have not saved this run to Très Fort.") },
        confirmButton = { TextButton(onClick = { delete = null; perform { withContext(Dispatchers.IO) { RunRecordingService.localWrite(permit) { store.delete(accountId,run.id) } } } }) { Text("Remove") } },
        dismissButton = { TextButton(onClick = { delete = null }) { Text("Cancel") } }) }
    export?.let { run -> AlertDialog(onDismissRequest = { export = null }, title = { Text("Save to Health Connect?") },
        text = { Column { Text("Save this run’s time, distance and recorded heart rate."); Row {
            Checkbox(shareRoute, onCheckedChange = { shareRoute = it }); Text("Include GPS route")
        } } },
        confirmButton = { TextButton(onClick = {
            export = null
            perform {
                val desired = exportPermissions(shareRoute, withContext(Dispatchers.IO) { store.points(accountId,run.id).any { it.hr != null } })
                val granted = HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions()
                if (granted.containsAll(desired)) exportRun(context,permit,run.id,shareRoute)
                else { healthGeneration = permit.generation; pendingHealth = run.id; pendingRoute = shareRoute; healthRequest.launch(desired) }
            }
        }) { Text("Save") } }, dismissButton = { TextButton(onClick = { export = null }) { Text("Cancel") } }) }
}

@SuppressLint("MissingPermission")
@Composable
private fun StrapChooser(onClose: () -> Unit, onChoose: (String,String) -> Unit) {
    val context = LocalContext.current
    val devices = remember { mutableStateMapOf<String,String>() }
    var status by remember { mutableStateOf("Looking for heart rate straps…") }
    DisposableEffect(context) {
        val scanner = runCatching { context.getSystemService(BluetoothManager::class.java)?.adapter?.bluetoothLeScanner }.getOrNull()
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                runCatching { devices[result.device.address] = result.scanRecord?.deviceName ?: result.device.name ?: result.device.address }
            }
            override fun onScanFailed(errorCode: Int) { status = "Scan failed. Check Bluetooth and try again." }
        }
        if (scanner == null) status = "Turn on Bluetooth to find a strap."
        else runCatching {
            scanner.startScan(listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(HeartStrap.serviceUuid)).build()),
                ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), callback)
        }.onFailure { status = "Allow Bluetooth access and try again." }
        onDispose { runCatching { scanner?.stopScan(callback) }; Unit }
    }
    AlertDialog(onDismissRequest = onClose,title = { Text("Choose a heart rate strap") },
        text = { Column { if (devices.isEmpty()) Text(status) else devices.toSortedMap().forEach { (address,name) ->
            TextButton(onClick = { onChoose(address,name) }) { Text(name) }
        } } }, confirmButton = { TextButton(onClick = onClose) { Text("Done") } })
}
