package com.nmarkspdx.tresfort

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.compose.ui.platform.LocalContext
import com.nmarkspdx.tresfort.activity.ActivityScreen
import com.nmarkspdx.tresfort.lifting.*
import com.nmarkspdx.tresfort.member.MemberScreen
import com.nmarkspdx.tresfort.member.parseMemberLink
import com.nmarkspdx.tresfort.plan.PlanScreen
import com.nmarkspdx.tresfort.recorder.RunRecorderScreen
import com.nmarkspdx.tresfort.recorder.RunRecordingService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var incoming by mutableStateOf<Uri?>(null)
    private var openRun by mutableStateOf(false)
    private var intendedAccount: String? = null

    private fun receive(intent: Intent) {
        incoming = intent.data?.takeIf { intent.action == Intent.ACTION_VIEW && parseMemberLink(it.toString()) != null }
        openRun = RunRecordingService.acceptsNotification(intent)
        intendedAccount = TrainingStore.get(this).state.value.access?.accountId
    }

    private fun handled() {
        incoming = null
        openRun = false
        intendedAccount = null
        setIntent(Intent(this, MainActivity::class.java))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        receive(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        intendedAccount?.let { outState.putString("incoming_member", it) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = TrainingStore.get(this)
        receive(intent)
        savedInstanceState?.getString("incoming_member")?.let { intendedAccount = it }
        setContent {
            val model by store.state.collectAsStateWithLifecycle()
            val scope = rememberCoroutineScope()
            TrainingTheme {
                val access = model.access
                when {
                    model.starting -> LoadingTraining()
                    access == null -> Welcome(model, onGoogle = { create ->
                        scope.launch { store.signIn(this@MainActivity, create) }
                    }, onLink = { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://app.tresfort.app/#settings/sign-in"))) })
                    else -> key(access) {
                        val matches = intendedAccount == null || intendedAccount == access.accountId
                        LaunchedEffect(access, incoming, openRun) {
                            if (!matches) handled()
                            else if (incoming != null || openRun) intendedAccount = access.accountId
                        }
                        MemberHome(model, store, access, this@MainActivity,
                            incoming.takeIf { matches }, openRun && matches, ::handled)
                    }
                }
            }
        }
    }
}

@Composable private fun Welcome(model: AppState, onGoogle: (Boolean) -> Unit, onLink: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.safeDrawingPadding().fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 28.dp, vertical = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            Image(painterResource(R.drawable.fort_foreground), null,
                Modifier.size(88.dp).clip(CircleShape).background(heroNavy))
            Spacer(Modifier.height(20.dp))
            Text("Très Fort", fontFamily = displayFace, style = MaterialTheme.typography.displayLarge)
            Text("Everything you train. One plan.", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(46.dp))
            model.message?.let { Text(it, textAlign = TextAlign.Center); Spacer(Modifier.height(12.dp)) }
            OutlinedButton(onClick = { onGoogle(false) }, enabled = !model.busy && BuildConfig.GOOGLE_WEB_CLIENT_ID.isNotBlank(),
                modifier = Modifier.testTag("googleSignIn").fillMaxWidth().heightIn(min = 52.dp)) {
                GoogleMark()
                Spacer(Modifier.width(10.dp))
                Text(if (model.busy) "Signing in…" else "Continue with Google")
            }
            if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) {
                Text("Google sign-in is unavailable in this build.", modifier = Modifier.padding(top = 12.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (model.unknownGoogle) {
                Button(onClick = { onGoogle(true) }, enabled = !model.busy, modifier = Modifier.fillMaxWidth()) {
                    Text("Create a new account with Google")
                }
            }
            Spacer(Modifier.height(20.dp))
            Text("Already train with Très Fort? Link Google to your existing account before signing in here.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center)
            TextButton(onClick = onLink) { Text("Open sign-in settings on the web") }
        }
    }
}

@Composable private fun GoogleMark() {
    val paths = remember {
        listOf(
            Color(0xFFEA4335) to PathParser().parsePathString("M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z").toPath(),
            Color(0xFF4285F4) to PathParser().parsePathString("M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z").toPath(),
            Color(0xFFFBBC05) to PathParser().parsePathString("M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z").toPath(),
            Color(0xFF34A853) to PathParser().parsePathString("M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z").toPath(),
        )
    }
    Canvas(Modifier.size(18.dp)) {
        scale(size.minDimension / 48f, pivot = Offset.Zero) {
            paths.forEach { (color, path) -> drawPath(path, color) }
        }
    }
}

@Composable private fun LoadingTraining() {
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.semantics { contentDescription = "Opening training" })
        }
    }
}

@Composable private fun MemberHome(model: AppState, store: TrainingStore, access: MemberAccess, activity: ComponentActivity,
                                   incoming: Uri?, openRun: Boolean, handled: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var today by remember { mutableStateOf(LocalDate.now()) }
    LaunchedEffect(Unit) { while (true) { today = LocalDate.now(); delay(30_000) } }
    var tab by rememberSaveable { mutableStateOf("Today") }
    var selected by rememberSaveable { mutableStateOf(today.toString()) }
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    var liftingDate by rememberSaveable { mutableStateOf<String?>(null) }
    var liftingSlot by rememberSaveable { mutableIntStateOf(0) }
    var recording by rememberSaveable { mutableStateOf(false) }
    var runSteps by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var allocating by remember { mutableStateOf(false) }
    val request: LiftRequest = { method, path, body -> access.request(method, path, body).jsonObject }
    val refreshedState: suspend () -> JsonObject = {
        store.refresh(access)
        val published = store.state.value
        if (published.access !== access) throw CancellationException("Session changed")
        requireNotNull(published.snapshot).state
    }
    val openLift: (LocalDate, Int) -> Unit = { date, slot -> liftingSlot = slot; liftingDate = date.toString() }
    val startWorkout: StartWorkout = { date, workout, slot ->
        val outdoor = workout.records("exercises").firstOrNull { it.text("exercise_id") == "ex_outdoor_run" }
        if (outdoor != null) {
            runSteps = outdoor["run_steps"]?.toString(); recording = true
        } else if (slot != null) openLift(date, slot)
        else if (!allocating) {
            val workoutId = workout.text("id")
            val planId = workout.text("plan_id")
            if (workoutId != null && planId != null) {
                allocating = true; error = null
                scope.launch {
                    try {
                        val receipt = withContext(Dispatchers.IO) {
                            createAdditionalLift(context, access.accountId, date, planId, workoutId, request)
                        }
                        val observed = refreshedState().records("sessions").firstOrNull {
                            it.text("id") == receipt.text("id")
                        }
                        checkNotNull(observed)
                        check(withContext(Dispatchers.IO) { confirmAdditionalLift(context, access.accountId, date, workoutId, receipt, observed) })
                        openLift(date, requireNotNull(observed.text("slot")?.toIntOrNull()))
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) { error = "Couldn’t confirm this workout. Retry to open the same session." }
                    finally { allocating = false }
                }
            }
        }
    }
    var pending by remember { mutableStateOf(emptyList<Pair<LocalDate, Int>>()) }
    LaunchedEffect(model.snapshot, liftingDate) {
        pending = withContext(Dispatchers.IO) { savedLiftDates(context, access.accountId) }
    }
    LaunchedEffect(incoming, openRun, model.deletionPending) {
        if (model.deletionPending) { tab = "Account"; liftingDate = null; recording = false }
        else if (incoming != null) { tab = "Account"; liftingDate = null; recording = false }
        else if (openRun) { runSteps = null; recording = true; handled() }
    }
    val inner = !model.deletionPending && (recording || liftingDate != null)
    val openCalendar: (LocalDate) -> Unit = { selected = it.toString(); tab = "Calendar" }
    BackHandler(!model.deletionPending && !confirmSignOut && (inner || tab != "Today")) {
        if (inner) { liftingDate = null; recording = false } else tab = "Today"
    }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        bottomBar = {
            if (!inner && !model.deletionPending) NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                listOf("Today", "Calendar", "Plan", "Activity", "Account").forEach { destination ->
                    NavigationBarItem(selected = tab == destination, onClick = { tab = destination },
                        icon = { TabIcon(destination) }, label = { Text(destination) })
                }
            }
        },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets).consumeWindowInsets(insets)) {
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 8.dp, top = 6.dp, bottom = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(if (inner) { if (recording) "Run" else "Workout" } else tab, modifier = Modifier.semantics { heading() }, fontFamily = displayFace,
                    style = MaterialTheme.typography.headlineLarge)
                if (inner) TextButton(onClick = { recording = false; liftingDate = null }) { Text("Back") }
                else if (tab != "Account" && !model.deletionPending) TextButton(enabled = !model.busy, onClick = { scope.launch { store.tryRefresh(access) } }) {
                    Text("Refresh")
                }
            }
            if (model.busy || allocating) LinearProgressIndicator(modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Refreshing training" })
            model.message?.let {
                Text(it, modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp),
                    style = MaterialTheme.typography.bodyMedium)
            }
            val snapshot = model.snapshot
            when {
                model.deletionPending || (tab == "Account" && !inner) -> MemberScreen(access, incoming, handled,
                    { confirmSignOut = true }, model.deletionPending) { store.deleteAccount(activity, access) }
                recording -> RunRecorderScreen(access.accountId, runSteps?.let { Json.parseToJsonElement(it) },
                    upload = { file, fields -> access.upload("/api/activities/recordings", file, "application/vnd.garmin.tcx+xml", fields) },
                    onSaved = { recording = false; runSteps = null; scope.launch { store.tryRefresh(access) } })
                liftingDate != null -> {
                    val date = LocalDate.parse(requireNotNull(liftingDate))
                    val session = snapshot?.state?.records("sessions")?.firstOrNull { it.text("date") == date.toString() &&
                        (it.text("slot")?.toIntOrNull() ?: 0) == liftingSlot }
                    val workoutId = session?.text("workout_id") ?: if (liftingSlot == 0)
                        snapshot?.calendar(date, date, today)?.firstOrNull()?.workoutId else null
                    val workout = workoutId?.let { snapshot?.workoutOn(it, date) }
                    // The checkpoint can still be opened when an old plan can no longer certify new work.
                    LiftingScreen(access.accountId, date, liftingSlot, snapshot?.plan?.text("id").orEmpty(),
                        snapshot?.planVersion?.toInt() ?: 0, workout, session,
                        snapshot?.state?.records("sets").orEmpty().filter { it.text("session_id") == session?.text("id") },
                        snapshot != null && workout != null, request, { store.refresh(access) }, { liftingDate = null },
                        plan = snapshot?.plan, observedAt = snapshot?.serverTime ?: 0L)
                }
                snapshot == null -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
                    if (!model.busy) TextButton(onClick = { scope.launch { store.tryRefresh(access) } }) { Text("Try again") }
                    if (tab == "Today") {
                        OutlinedButton(onClick = { runSteps = null; recording = true }) { Text("Record a run") }
                        pending.forEach { (date, slot) ->
                            TextButton(onClick = { openLift(date, slot) }) { Text("Resume $date · workout ${slot + 1}") }
                        }
                    }
                }
                tab == "Activity" -> ActivityScreen(access.accountId, snapshot.state, access) { store.refresh(access) }
                tab == "Plan" -> PlanScreen(access.accountId, snapshot.state, access, refresh = refreshedState)
                tab == "Calendar" -> TrainingCalendar(snapshot, today, LocalDate.parse(selected),
                    onDate = { selected = it.toString() }, startWorkout = startWorkout)
                else -> TodayPage(snapshot, today, openCalendar, startWorkout, { runSteps = null; recording = true }, pending, openLift)

            }
        }
    }
    error?.let { message -> AlertDialog(onDismissRequest = { error = null }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { error = null }) { Text("OK") } }) }
    if (confirmSignOut) AlertDialog(onDismissRequest = { confirmSignOut = false },
        title = { Text("Sign out of Très Fort?") },
        text = { Text("Your saved calendar will be removed. Pending workouts and uploads stay on this device for the next time you sign in to this account.") },
        confirmButton = { TextButton(onClick = { confirmSignOut = false; handled(); scope.launch { store.signOut() } }) { Text("Sign out") } },
        dismissButton = { TextButton(onClick = { confirmSignOut = false }) { Text("Cancel") } })
}

@Composable private fun TabIcon(tab: String) {
    val color = LocalContentColor.current
    Canvas(Modifier.size(22.dp)) {
        val unit = size.minDimension / 24f
        val line = 1.8f * unit
        fun point(x: Int, y: Int) = androidx.compose.ui.geometry.Offset(x * unit, y * unit)
        fun segment(x: Int, y: Int, xx: Int, yy: Int) = drawLine(color, point(x,y), point(xx,yy), line)
        when (tab) {
            "Today" -> {
                segment(2,11,12,3); segment(12,3,22,11)
                segment(5,9,5,21); segment(5,21,19,21); segment(19,21,19,9)
            }
            "Plan" -> {
                segment(4,5,20,5); segment(4,12,20,12); segment(4,19,14,19)
            }
            "Activity" -> {
                segment(2,13,7,13); segment(7,13,10,5); segment(10,5,14,19); segment(14,19,17,10); segment(17,10,22,10)
            }
            "Calendar" -> {
                drawRect(color, point(3,5), androidx.compose.ui.geometry.Size(18*unit,16*unit),
                    style = androidx.compose.ui.graphics.drawscope.Stroke(line))
                segment(3,10,21,10); segment(7,3,7,7); segment(17,3,17,7)
            }
            else -> {
                drawCircle(color, 4*unit, point(12,7), style = androidx.compose.ui.graphics.drawscope.Stroke(line))
                drawArc(color, 180f, 180f, false, point(3,13), androidx.compose.ui.geometry.Size(18*unit,16*unit),
                    style = androidx.compose.ui.graphics.drawscope.Stroke(line))
            }
        }
    }
}
