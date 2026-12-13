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
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import com.nmarkspdx.tresfort.HeroContent
import com.nmarkspdx.tresfort.LookCCard
import com.nmarkspdx.tresfort.SectionKicker
import com.nmarkspdx.tresfort.SignalPillButton
import com.nmarkspdx.tresfort.TresFortTheme
import com.nmarkspdx.tresfort.displayFace
import com.nmarkspdx.tresfort.numberFace
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private fun Context.allowed(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
private fun duration(ms: Long): String = RunFormat.durationMs(ms)
private fun label(run: Run) = Instant.ofEpochMilli(run.start).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("MMM d, HH:mm"))
private fun distanceLabel(meters: Double, unit: RunDistanceUnit = RunDistanceUnit.KILOMETERS) =
    RunFormat.distanceWithUnit(meters, unit)

private const val RECORDER_PREFS = "tresfort_run_recorder_prefs"
private const val PREF_UNIT = "unit"
private const val PREF_AUTO_PAUSE = "auto_pause"
private const val PREF_SPEAK_SPLITS = "speak_splits"

private fun loadDistanceUnit(context: Context): RunDistanceUnit {
    val raw = context.getSharedPreferences(RECORDER_PREFS, Context.MODE_PRIVATE).getString(PREF_UNIT, null)
    return RunDistanceUnit.entries.firstOrNull { it.name == raw } ?: RunDistanceUnit.MILES
}

@Composable
fun RunRecorderScreen(
    accountId: String,
    plannedSteps: JsonElement?,
    upload: suspend (File, Map<String, String>) -> JsonObject,
    onSaved: () -> Unit,
) {
    val permit = remember(accountId) { RunRecordingService.permit(accountId) }
    if (permit == null) {
        Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
            Text("Sign in again to open the recorder.", color = TresFortTheme.colors.muted)
        }
    } else {
        key(accountId) { MemberRecorder(permit, plannedSteps, upload, onSaved) }
    }
}

@Composable
private fun MemberRecorder(
    permit: RunPermit,
    plannedSteps: JsonElement?,
    upload: suspend (File, Map<String, String>) -> JsonObject,
    onSaved: () -> Unit,
) {
    val accountId = permit.owner
    val context = LocalContext.current
    val colors = TresFortTheme.colors
    val scope = rememberCoroutineScope()
    val store = remember { RunStore.of(context) }
    val revision by store.revision.collectAsState()
    val live by RunRecordingService.active.collectAsState()
    val liveState by RunRecordingService.liveRun.collectAsState()
    val hr by RunRecordingService.bpm.collectAsState()
    val currentPace by RunRecordingService.currentPaceSecPerUnit.collectAsState()
    val serverError by RunRecordingService.errors.collectAsState()
    val prefs = remember(context) { context.getSharedPreferences(RECORDER_PREFS, Context.MODE_PRIVATE) }
    var runs by remember { mutableStateOf<List<Run>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var unit by rememberSaveable { mutableStateOf(loadDistanceUnit(context)) }
    var auto by rememberSaveable { mutableStateOf(prefs.getBoolean(PREF_AUTO_PAUSE, true)) }
    var speakSplits by rememberSaveable { mutableStateOf(prefs.getBoolean(PREF_SPEAK_SPLITS, true)) }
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
    var locationGeneration by rememberSaveable { mutableStateOf<String?>(null) }
    var bluetoothGeneration by rememberSaveable { mutableStateOf<String?>(null) }
    var healthGeneration by rememberSaveable { mutableStateOf<String?>(null) }
    val parsedSteps = remember(plannedSteps) { runCatching { expandedSteps(plannedSteps) } }

    LaunchedEffect(revision) {
        try {
            runs = withContext(Dispatchers.IO) { store.list(accountId) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = "Your recordings couldn’t be opened."
        }
    }

    fun perform(block: suspend () -> Unit) {
        if (!busy) {
            busy = true
            error = null
            scope.launch {
                try {
                    RunRecordingService.checkPermit(permit)
                    block()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    error = "Couldn’t finish that action. Your saved recording is available here."
                } finally {
                    busy = false
                }
            }
        }
    }

    fun startOrResume(id: String) = perform {
        val row = withContext(Dispatchers.IO) {
            if (id == "new") {
                val new = Run.start(
                    owner = accountId,
                    now = System.currentTimeMillis(),
                    steps = parsedSteps.getOrThrow(),
                    auto = auto,
                    strap = strap,
                    unit = unit,
                    speakSplits = speakSplits,
                ).paused(RunPhase.PAUSED)
                RunRecordingService.localWrite(permit) { store.create(new) }
                new
            } else requireNotNull(store.get(accountId, id))
        }
        RunRecordingService.send(context, permit, row, RunRecordingService.RESUME)
    }

    val locationRequest = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val id = pendingLocation
        pendingLocation = null
        if (locationGeneration == permit.generation) {
            if (id != null && context.allowed(Manifest.permission.ACCESS_FINE_LOCATION)) startOrResume(id)
            else error = "Allow precise location to record a GPS run."
        }
    }

    fun requestStart(id: String) {
        val perms = buildList {
            if (!context.allowed(Manifest.permission.ACCESS_FINE_LOCATION)) {
                add(Manifest.permission.ACCESS_FINE_LOCATION)
                add(Manifest.permission.ACCESS_COARSE_LOCATION)
            }
            if (Build.VERSION.SDK_INT >= 33 && !context.allowed(Manifest.permission.POST_NOTIFICATIONS)) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        if (perms.isEmpty()) startOrResume(id)
        else {
            locationGeneration = permit.generation
            pendingLocation = id
            locationRequest.launch(perms.toTypedArray())
        }
    }

    val bluetoothRequest = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (bluetoothGeneration == permit.generation) {
            if (granted.values.all { it }) showDevices = true else error = "Bluetooth permission is needed to choose a strap."
        }
    }

    val healthRequest = rememberLauncherForActivityResult(PermissionController.createRequestPermissionResultContract()) { grants ->
        val id = pendingHealth
        pendingHealth = null
        if (healthGeneration == permit.generation) {
            if (id != null && grants.isNotEmpty()) perform { exportRun(context, permit, id, pendingRoute) }
            else error = "Health Connect export was cancelled."
        }
    }

    val rows = runs.orEmpty()
    val storedCurrent = rows.firstOrNull { it.phase != RunPhase.FINISHED }
    val current = if (
        storedCurrent != null &&
        liveState?.owner == accountId &&
        liveState?.id == storedCurrent.id &&
        liveState?.phase != RunPhase.FINISHED
    ) {
        liveState
    } else storedCurrent
    val attached = current != null && live == (accountId to current.id)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(
            text = "RUN RECORDER",
            fontFamily = displayFace,
            fontSize = 36.sp,
            lineHeight = 38.sp,
            color = colors.text,
            modifier = Modifier.padding(horizontal = 4.dp),
        )

        error?.let { msg ->
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Text(msg, style = MaterialTheme.typography.bodySmall, color = colors.danger, modifier = Modifier.padding(14.dp))
            }
        }
        serverError?.takeIf { it.first == accountId }?.let { (_, msg) ->
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Text(msg, style = MaterialTheme.typography.bodySmall, color = colors.danger, modifier = Modifier.padding(14.dp))
            }
        }

        if (runs == null) {
            Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = colors.accent)
            }
        } else if (current == null) {
            // Pre-run Look C setup card
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (parsedSteps.isFailure) {
                        Text("The planned steps couldn’t be read.", style = MaterialTheme.typography.bodySmall, color = colors.danger)
                    }
                    parsedSteps.getOrNull()?.takeIf { it.isNotEmpty() }?.let { steps ->
                        Surface(shape = RoundedCornerShape(12.dp), color = colors.bg, modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                SectionKicker("Planned workout · ${steps.size} steps")
                                Text(steps.first().instruction, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = colors.text)
                            }
                        }
                    }

                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Column {
                            Text("Distance units", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                            Text("Used for pace, splits and announcements.", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            RunDistanceUnit.entries.forEach { option ->
                                FilterChip(
                                    selected = unit == option,
                                    onClick = {
                                        unit = option
                                        prefs.edit().putString(PREF_UNIT, option.name).apply()
                                    },
                                    label = { Text(option.title) },
                                )
                            }
                        }
                    }

                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(Modifier.weight(1f)) {
                            val hasPlan = parsedSteps.getOrNull()?.isNotEmpty() == true
                            Text(
                                text = if (hasPlan) "Announce each ${unit.spokenName}, step and target"
                                else "Announce each ${unit.spokenName}",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.text,
                            )
                            Text("Speaks split times and average pace while running.", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        }
                        Switch(
                            checked = speakSplits,
                            onCheckedChange = { enabled ->
                                speakSplits = enabled
                                prefs.edit().putBoolean(PREF_SPEAK_SPLITS, enabled).apply()
                            },
                        )
                    }

                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("Auto-pause at stops", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                            Text("Uses motion and GPS to pause when you stop.", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        }
                        Switch(
                            checked = auto,
                            onCheckedChange = { enabled ->
                                auto = enabled
                                prefs.edit().putBoolean(PREF_AUTO_PAUSE, enabled).apply()
                            },
                        )
                    }

                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("Heart rate strap", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                            Text(strapName ?: "No strap selected (optional)", style = MaterialTheme.typography.labelSmall, color = colors.muted)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (strap != null) {
                                TextButton(onClick = { strap = null; strapName = null }) {
                                    Text("Clear", color = colors.muted)
                                }
                            }
                            TextButton(onClick = {
                                val required = if (Build.VERSION.SDK_INT >= 31) {
                                    listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
                                } else {
                                    listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
                                }
                                if (required.all { context.allowed(it) }) showDevices = true
                                else {
                                    bluetoothGeneration = permit.generation
                                    bluetoothRequest.launch(required.toTypedArray())
                                }
                            }) {
                                Text(if (strap == null) "Choose" else "Change", color = colors.accent, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }

                    SignalPillButton(
                        enabled = !busy && parsedSteps.isSuccess && pendingLocation == null && live == null,
                        modifier = Modifier.fillMaxWidth().height(54.dp),
                        onClick = { requestStart("new") },
                    ) {
                        Text("Start run", fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    }
                }
            }
        } else {
            // Active Run Look C Navy Hero HUD
            val phaseLabel = when {
                !attached && current.phase == RunPhase.RECOVERY -> "RECOVERY INTERRUPTED"
                !attached -> "READY TO RESUME"
                current.phase == RunPhase.AUTO_PAUSED -> "AUTO-PAUSED"
                current.phase == RunPhase.PAUSED -> "PAUSED"
                current.phase == RunPhase.RECOVERY -> "RECOVERY HEART RATE"
                else -> "RECORDING"
            }
            val activeUnit = current.unit
            val currentPaceText = if (attached && current.phase == RunPhase.RUNNING) {
                RunFormat.paceWithUnit(currentPace, activeUnit)
            } else {
                "– /${activeUnit.abbreviation}"
            }
            val avgPaceText = formatRunPace(current.movingMs, current.meters, activeUnit) ?: "– /${activeUnit.abbreviation}"

            HeroContent {
                val heroColors = TresFortTheme.colors
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = heroColors.hero,
                    border = if (colors.dark) BorderStroke(1.dp, heroColors.heroEdge) else null,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text(
                            text = phaseLabel,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 1.6.sp,
                            color = if (attached && current.phase == RunPhase.RUNNING) heroColors.fortOrangeText else heroColors.fortLabel,
                        )
                        Text(
                            text = duration(current.movingMs),
                            fontFamily = numberFace,
                            fontSize = 52.sp,
                            lineHeight = 56.sp,
                            color = heroColors.text,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("DISTANCE", fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = heroColors.fortLabel)
                                Text(distanceLabel(current.meters, activeUnit), fontFamily = numberFace, fontSize = 20.sp, color = heroColors.text)
                            }
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("PACE", fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = heroColors.fortLabel)
                                Text(currentPaceText, fontFamily = numberFace, fontSize = 20.sp, color = heroColors.fortOrangeText)
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("AVG PACE", fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = heroColors.fortLabel)
                                Text(avgPaceText, fontFamily = numberFace, fontSize = 18.sp, color = heroColors.text)
                            }
                            if (current.strap != null) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text("HR", fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, color = heroColors.fortLabel)
                                    Text(
                                        text = if (attached && hr != null) "$hr bpm" else "—",
                                        fontFamily = numberFace,
                                        fontSize = 18.sp,
                                        color = heroColors.fortOrangeText,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Active planned step card
            current.step?.let { step ->
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SectionKicker("Step ${current.laps.size + 1} of ${current.steps.size}")
                            if (attached && current.phase == RunPhase.RUNNING) {
                                TextButton(onClick = { perform { RunRecordingService.send(context, permit, current, RunRecordingService.SKIP) } }) {
                                    Text("Skip step", color = colors.accent, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                        Text(step.instruction, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = colors.text)
                        val lapSec = ((current.movingMs - current.lapStartMs) / 1000L).coerceAtLeast(0L)
                        val lapMeters = (current.meters - current.lapStartMeters).coerceAtLeast(0.0)
                        val progressText = buildList {
                            step.duration?.let { add("${duration(lapSec * 1000L)} / ${duration(it * 1000L)}") }
                            step.distance?.let { add("${lapMeters.roundToInt()} / ${it.roundToInt()} m") }
                        }.joinToString(" · ")
                        if (progressText.isNotEmpty()) {
                            Text(
                                text = progressText,
                                fontFamily = numberFace,
                                fontSize = 14.sp,
                                color = colors.accent,
                            )
                        }
                    }
                }
            }

            // Live recovery HR card during post-stop recovery window
            if (current.phase == RunPhase.RECOVERY) {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SectionKicker("Measuring heart rate recovery (2 min)")
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Column(Modifier.weight(1f)) {
                                Text("AT STOP", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = colors.muted)
                                Text(current.recovery0?.let { "$it bpm" } ?: "—", fontFamily = numberFace, fontSize = 18.sp, color = colors.text)
                            }
                            Column(Modifier.weight(1f)) {
                                Text("60 SEC", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = colors.muted)
                                Text(current.recovery60?.let { "$it bpm" } ?: "Waiting…", fontFamily = numberFace, fontSize = 18.sp, color = colors.text)
                            }
                            Column(Modifier.weight(1f)) {
                                Text("120 SEC", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = colors.muted)
                                Text(current.recovery120?.let { "$it bpm" } ?: "Waiting…", fontFamily = numberFace, fontSize = 18.sp, color = colors.text)
                            }
                        }
                    }
                }
            }

            // Primary playback controls
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (current.phase != RunPhase.RECOVERY) {
                    val isMoving = attached && (current.phase == RunPhase.RUNNING || current.phase == RunPhase.AUTO_PAUSED)
                    SignalPillButton(
                        enabled = !busy,
                        modifier = Modifier.weight(1f).height(52.dp),
                        onClick = {
                            if (isMoving) perform { RunRecordingService.send(context, permit, current, RunRecordingService.PAUSE) }
                            else requestStart(current.id)
                        },
                    ) {
                        Text(if (isMoving) "Pause" else "Resume", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                    }
                }
                OutlinedButton(
                    onClick = { confirmStop = current },
                    enabled = !busy,
                    shape = CircleShape,
                    border = BorderStroke(1.dp, colors.surface2),
                    colors = ButtonDefaults.outlinedButtonColors(containerColor = colors.surface),
                    modifier = Modifier.weight(1f).height(52.dp),
                ) {
                    Text(
                        text = if (current.phase == RunPhase.RECOVERY) "Save now" else "Finish",
                        color = colors.accent,
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp,
                    )
                }
            }

            // Live completed splits / laps during run
            if (current.laps.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    SectionKicker("Completed splits", modifier = Modifier.padding(horizontal = 4.dp))
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            current.laps.forEachIndexed { idx, lap ->
                                if (idx > 0) HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                                val kind = (lap["kind"] as? JsonPrimitive)?.contentOrNull ?: "Lap ${idx + 1}"
                                val movingS = (lap["moving_s"] as? JsonPrimitive)?.doubleOrNull ?: 0.0
                                val distM = (lap["distance_m"] as? JsonPrimitive)?.doubleOrNull ?: 0.0
                                val avgHr = (lap["avg_hr"] as? JsonPrimitive)?.intOrNull
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(kind.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
                                        val detail = buildList {
                                            if (distM >= 10.0) add(distanceLabel(distM, current.unit))
                                            avgHr?.let { add("$it bpm") }
                                        }.joinToString(" · ")
                                        if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.labelSmall, color = colors.muted)
                                    }
                                    Column(horizontalAlignment = Alignment.End) {
                                        Text(duration((movingS * 1000).toLong()), fontFamily = numberFace, fontSize = 14.sp, color = colors.text)
                                        formatRunPace((movingS * 1000).toLong(), distM, current.unit)?.let {
                                            Text(it, style = MaterialTheme.typography.labelSmall, color = colors.accent)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Saved finished recordings on this device
        val finishedRuns = rows.filter { it.phase == RunPhase.FINISHED }
        if (finishedRuns.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionKicker("Saved on this device", modifier = Modifier.padding(horizontal = 4.dp))
                finishedRuns.forEach { run ->
                    LookCCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column {
                                    Text(label(run), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = colors.text)
                                    val stats = buildList {
                                        add(duration(run.movingMs))
                                        add(distanceLabel(run.meters, run.unit))
                                        formatRunPace(run.movingMs, run.meters, run.unit)?.let(::add)
                                    }.joinToString(" · ")
                                    Text(stats, style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"), color = colors.muted)
                                }
                                if (run.uploaded) {
                                    Text("Saved", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = colors.done)
                                }
                            }

                            if (!run.uploaded) {
                                SignalPillButton(
                                    enabled = !busy && run.movingMs > 0,
                                    modifier = Modifier.fillMaxWidth().height(46.dp),
                                    onClick = {
                                        perform {
                                            withContext(Dispatchers.IO) {
                                                val file = File.createTempFile("run-${run.id}-", ".tcx", context.cacheDir)
                                                try {
                                                    val samples = store.points(accountId, run.id)
                                                    writeTcx(file, run, samples)
                                                    if (file.length() > 10L * 1024 * 1024) {
                                                        val stride = (file.length() / (8L * 1024 * 1024)).toInt() + 1
                                                        val reduced = samples.filterIndexed { i, p ->
                                                            i % stride == 0 ||
                                                                samples.getOrNull(i - 1)?.segment != p.segment ||
                                                                samples.getOrNull(i + 1)?.segment != p.segment
                                                        }
                                                        writeTcx(file, run, reduced)
                                                    }
                                                    RunRecordingService.checkPermit(permit)
                                                    val result = upload(file, run.uploadFields())
                                                    check(
                                                        result["ok"]?.jsonPrimitive?.booleanOrNull == true &&
                                                            result["recording_id"]?.jsonPrimitive?.content == run.id,
                                                    )
                                                    RunRecordingService.localWrite(permit) { store.mark(accountId, run.id, health = false) }
                                                } finally {
                                                    file.delete()
                                                }
                                            }
                                            onSaved()
                                        }
                                    },
                                ) {
                                    Text("Save to Très Fort", fontWeight = FontWeight.Bold)
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                when {
                                    run.healthExported -> Text("Saved to Health Connect", style = MaterialTheme.typography.labelSmall, color = colors.done)
                                    run.movingMs > 0 && HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE -> {
                                        if (run.healthPauses() != null) {
                                            TextButton(enabled = !busy, onClick = { shareRoute = false; export = run }) {
                                                Text("Save to Health Connect", color = colors.accent, fontWeight = FontWeight.SemiBold)
                                            }
                                        } else {
                                            Text(
                                                text = "Health Connect export unavailable (missing pause boundaries).",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.muted,
                                                modifier = Modifier.weight(1f),
                                            )
                                        }
                                    }
                                    else -> Spacer(Modifier.width(1.dp))
                                }
                                TextButton(onClick = { delete = run }, enabled = !busy) {
                                    Text("Remove copy", color = colors.danger)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showDevices) StrapChooser(
        onClose = { showDevices = false },
        onChoose = { address, name ->
            strap = address
            strapName = name
            showDevices = false
        },
    )

    confirmStop?.let { run ->
        AlertDialog(
            onDismissRequest = { confirmStop = null },
            containerColor = colors.surface,
            title = { Text(if (run.phase == RunPhase.RECOVERY) "Finish recovery now?" else "Finish this run?", fontWeight = FontWeight.Bold, color = colors.text) },
            text = { Text("The recording will stay on this phone until you choose where to save it.", color = colors.muted) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmStop = null
                        perform {
                            if (live == (accountId to run.id)) {
                                RunRecordingService.send(context, permit, run, RunRecordingService.FINISH)
                            } else {
                                withContext(Dispatchers.IO) {
                                    val row = requireNotNull(store.get(accountId, run.id))
                                    check(row.phase != RunPhase.FINISHED)
                                    val e = RunEngine(row, 0)
                                    if (row.phase == RunPhase.RECOVERY) e.finishRecovery() else e.finish(0)
                                    RunRecordingService.localWrite(permit) { store.save(e.run) }
                                }
                            }
                        }
                    },
                ) { Text("Finish", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { confirmStop = null }) { Text("Keep going", color = colors.muted) } },
        )
    }

    delete?.let { run ->
        AlertDialog(
            onDismissRequest = { delete = null },
            containerColor = colors.surface,
            title = { Text("Remove this recording from the phone?", fontWeight = FontWeight.Bold, color = colors.text) },
            text = { Text(if (run.uploaded) "Your run is saved to Très Fort." else "You have not saved this run to Très Fort.", color = colors.muted) },
            confirmButton = {
                TextButton(
                    onClick = {
                        delete = null
                        perform {
                            withContext(Dispatchers.IO) { RunRecordingService.localWrite(permit) { store.delete(accountId, run.id) } }
                        }
                    },
                ) { Text("Remove", color = colors.danger, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { delete = null }) { Text("Cancel", color = colors.accent) } },
        )
    }

    export?.let { run ->
        AlertDialog(
            onDismissRequest = { export = null },
            containerColor = colors.surface,
            title = { Text("Save to Health Connect?", fontWeight = FontWeight.Bold, color = colors.text) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Save this run’s time, distance and recorded heart rate.", color = colors.muted)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(shareRoute, onCheckedChange = { shareRoute = it })
                        Text("Include GPS route", color = colors.text)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        export = null
                        perform {
                            val desired = exportPermissions(shareRoute, withContext(Dispatchers.IO) { store.points(accountId, run.id).any { it.hr != null } })
                            val granted = HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions()
                            if (granted.containsAll(desired)) exportRun(context, permit, run.id, shareRoute)
                            else {
                                healthGeneration = permit.generation
                                pendingHealth = run.id
                                pendingRoute = shareRoute
                                healthRequest.launch(desired)
                            }
                        }
                    },
                ) { Text("Save", color = colors.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = { TextButton(onClick = { export = null }) { Text("Cancel", color = colors.muted) } },
        )
    }
}

@SuppressLint("MissingPermission")
@Composable
private fun StrapChooser(onClose: () -> Unit, onChoose: (String, String) -> Unit) {
    val context = LocalContext.current
    val colors = TresFortTheme.colors
    val devices = remember { mutableStateMapOf<String, String>() }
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
            scanner.startScan(
                listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(HeartStrap.serviceUuid)).build()),
                ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
                callback,
            )
        }.onFailure { status = "Allow Bluetooth access and try again." }
        onDispose { runCatching { scanner?.stopScan(callback) }; Unit }
    }
    AlertDialog(
        onDismissRequest = onClose,
        containerColor = colors.surface,
        title = { Text("Choose a heart rate strap", fontWeight = FontWeight.Bold, color = colors.text) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (devices.isEmpty()) Text(status, color = colors.muted)
                else devices.toSortedMap().forEach { (address, name) ->
                    TextButton(onClick = { onChoose(address, name) }) {
                        Text(name, color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text("Done", color = colors.accent) } },
    )
}
