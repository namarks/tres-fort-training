package com.nmarkspdx.tresfort

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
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
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nmarkspdx.tresfort.activity.ActivityScreen
import com.nmarkspdx.tresfort.lifting.*
import com.nmarkspdx.tresfort.member.GroupTabScreen
import com.nmarkspdx.tresfort.member.MemberLink
import com.nmarkspdx.tresfort.member.MemberScreen
import com.nmarkspdx.tresfort.member.parseMemberLink
import com.nmarkspdx.tresfort.plan.PlanScreen
import com.nmarkspdx.tresfort.recorder.RunRecorderScreen
import com.nmarkspdx.tresfort.recorder.RunRecordingService
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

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
                    access == null -> Welcome(
                        model = model,
                        onGoogle = { create -> scope.launch { store.signIn(this@MainActivity, create) } },
                        onLink = { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://app.tresfort.app/#settings/sign-in"))) },
                    )
                    else -> key(access) {
                        val matches = intendedAccount == null || intendedAccount == access.accountId
                        LaunchedEffect(access, incoming, openRun) {
                            if (!matches) handled()
                            else if (incoming != null || openRun) intendedAccount = access.accountId
                        }
                        MemberHome(
                            model = model,
                            store = store,
                            access = access,
                            activity = this@MainActivity,
                            incoming = incoming.takeIf { matches },
                            openRun = openRun && matches,
                            handled = ::handled,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Welcome(model: AppState, onGoogle: (Boolean) -> Unit, onLink: () -> Unit) {
    val colors = TresFortTheme.colors
    Surface(color = colors.bg, modifier = Modifier.fillMaxSize()) {
        BoxWithConstraints(modifier = Modifier.safeDrawingPadding().fillMaxSize()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = maxHeight)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 28.dp, vertical = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(
                    modifier = Modifier.padding(top = 56.dp, bottom = 32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Image(
                        painter = painterResource(R.drawable.fort_foreground),
                        contentDescription = null,
                        modifier = Modifier
                            .size(96.dp)
                            .clip(RoundedCornerShape(22.dp))
                            .background(colors.fortNavy),
                    )
                    Spacer(Modifier.height(22.dp))
                    Text(
                        text = "Très Fort",
                        fontFamily = displayFace,
                        fontSize = 52.sp,
                        lineHeight = 52.sp,
                        color = colors.text,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = "Everything you train. One plan.",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.muted,
                    )
                }
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    model.message?.let {
                        Text(it, textAlign = TextAlign.Center, color = colors.text, style = MaterialTheme.typography.bodyMedium)
                    }
                    OutlinedButton(
                        onClick = { onGoogle(false) },
                        enabled = !model.busy && BuildConfig.GOOGLE_WEB_CLIENT_ID.isNotBlank(),
                        shape = CircleShape,
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = colors.surface,
                            contentColor = colors.text,
                        ),
                        border = BorderStroke(1.dp, colors.dim),
                        modifier = Modifier.testTag("googleSignIn").fillMaxWidth().heightIn(min = 52.dp),
                    ) {
                        GoogleMark()
                        Spacer(Modifier.width(12.dp))
                        Text(
                            text = if (model.busy) "Signing in…" else "Continue with Google",
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 16.sp,
                        )
                    }
                    if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) {
                        Text(
                            text = "Google sign-in is unavailable in this build.",
                            color = colors.muted,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    if (model.unknownGoogle) {
                        SignalPillButton(
                            onClick = { onGoogle(true) },
                            enabled = !model.busy,
                            modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                        ) {
                            Text("Create a new account with Google", fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "Already use Très Fort with Apple? Link Google in your account settings on the web first to keep your plan and history.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                        textAlign = TextAlign.Center,
                    )
                    TextButton(onClick = onLink) {
                        Text("Open sign-in settings on the web", color = colors.accent, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }
    }
}

@Composable
private fun GoogleMark() {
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

@Composable
private fun LoadingTraining() {
    Surface(Modifier.fillMaxSize(), color = TresFortTheme.colors.bg) {
        Box(contentAlignment = Alignment.Center) {
            CircularProgressIndicator(
                color = TresFortTheme.colors.accent,
                modifier = Modifier.semantics { contentDescription = "Opening training" },
            )
        }
    }
}

private data class NavTab(val key: String, val label: String, val icon: TrainingIcon)

private val lookCTabs = listOf(
    NavTab("Today", "Today", TrainingIcon.TODAY),
    NavTab("Plan", "Plan", TrainingIcon.PLAN),
    NavTab("Activity", "Activity", TrainingIcon.ACTIVITY),
    NavTab("Group", "Group", TrainingIcon.GROUP),
)

@Composable
private fun MemberHome(
    model: AppState,
    store: TrainingStore,
    access: MemberAccess,
    activity: ComponentActivity,
    incoming: Uri?,
    openRun: Boolean,
    handled: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val colors = TresFortTheme.colors

    var today by remember { mutableStateOf(LocalDate.now()) }
    LaunchedEffect(Unit) { while (true) { today = LocalDate.now(); delay(30_000) } }

    var tab by rememberSaveable { mutableStateOf("Today") }
    var calendarOpen by rememberSaveable { mutableStateOf(false) }
    var accountOpen by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf(today.toString()) }
    var showAddSheet by rememberSaveable { mutableStateOf(false) }
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    var liftingDate by rememberSaveable { mutableStateOf<String?>(null) }
    var liftingSlot by rememberSaveable { mutableIntStateOf(0) }
    var liftingFreestyle by rememberSaveable { mutableStateOf(false) }
    var recording by rememberSaveable { mutableStateOf(false) }
    var runSteps by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var mutating by remember { mutableStateOf(false) }

    // Cross-tab handoff into Activity detail or prefilled manual activity log
    var pendingActivityId by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingLogSport by rememberSaveable { mutableStateOf<String?>(null) }
    var pendingLogTitle by rememberSaveable { mutableStateOf<String?>(null) }
    var openManualLog by rememberSaveable { mutableStateOf(false) }

    val request: LiftRequest = { method, path, body -> access.request(method, path, body).jsonObject }
    val refreshedState: suspend () -> JsonObject = {
        store.refresh(access)
        val published = store.state.value
        if (published.access !== access) throw CancellationException("Session changed")
        requireNotNull(published.snapshot).state
    }

    val openLift: (LocalDate, Int) -> Unit = { date, slot ->
        calendarOpen = false
        accountOpen = false
        liftingFreestyle = false
        liftingSlot = slot
        liftingDate = date.toString()
    }
    val startFreestyleToday: () -> Unit = {
        val snapshot = model.snapshot
        val planId = snapshot?.plan?.text("id")
        if (snapshot != null && !planId.isNullOrBlank() && !mutating) {
            val day = snapshot.calendar(today, today, today).firstOrNull()
            val pendingToday = savedLiftDates(context, access.accountId)
                .filter { it.first == today }
                .map { it.second }
                .toSet()
            val usePrimarySlot = canStartFreestyleOnPrimarySlot(
                sessions = snapshot.state.records("sessions"),
                projectedPrimary = day?.primary,
                projectedWorkoutId = day?.workoutId,
                pendingSlotsOnDate = pendingToday,
                date = today,
            )
            if (usePrimarySlot) {
                calendarOpen = false
                accountOpen = false
                liftingFreestyle = true
                liftingSlot = 0
                liftingDate = today.toString()
            } else {
                mutating = true; error = null
                scope.launch {
                    try {
                        val receipt = withContext(Dispatchers.IO) {
                            createAdditionalFreestyleLift(context, access.accountId, today, planId, request)
                        }
                        val observed = refreshedState().records("sessions").firstOrNull {
                            it.text("id") == receipt.text("id")
                        }
                        checkNotNull(observed)
                        check(withContext(Dispatchers.IO) {
                            confirmAdditionalFreestyleLift(context, access.accountId, today, receipt, observed)
                        })
                        calendarOpen = false
                        accountOpen = false
                        liftingFreestyle = true
                        liftingSlot = requireNotNull(observed.text("slot")?.toIntOrNull())
                        liftingDate = today.toString()
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) { error = "Couldn’t start a freestyle workout. Check your connection and try again." }
                    finally { mutating = false }
                }
            }
        }
    }
    val openRunRecorder: (JsonElement?) -> Unit = { steps ->
        calendarOpen = false
        accountOpen = false
        runSteps = steps?.toString()
        recording = true
    }
    val openManualActivity: (String?, String?) -> Unit = { sport, title ->
        calendarOpen = false
        accountOpen = false
        pendingActivityId = null
        pendingLogSport = sport
        pendingLogTitle = title
        openManualLog = true
        tab = "Activity"
    }
    val openActivityDetail: (String) -> Unit = { activityId ->
        calendarOpen = false
        accountOpen = false
        openManualLog = false
        pendingActivityId = activityId
        tab = "Activity"
    }
    val openCalendar: (LocalDate) -> Unit = { date ->
        selected = date.toString()
        accountOpen = false
        calendarOpen = true
    }

    val startWorkout: StartWorkout = { date, workout, slot ->
        when (workoutKind(workout)) {
            WorkoutKind.RUN -> {
                val steps = workout.records("exercises").firstOrNull { it.text("exercise_id") == "ex_outdoor_run" }?.get("run_steps")
                openRunRecorder(steps)
            }
            WorkoutKind.ACTIVITY -> {
                val title = workout.text("name")
                val sport = title?.let(::sportForActivityName)
                if (sport == "run") openRunRecorder(null)
                else openManualActivity(sport, title)
            }
            WorkoutKind.LIFT -> {
                if (slot != null) openLift(date, slot)
                else if (!mutating) {
                    val workoutId = workout.text("id")
                    val planId = workout.text("plan_id") ?: model.snapshot?.plan?.text("id")
                    if (workoutId != null && planId != null) {
                        mutating = true; error = null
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
                            finally { mutating = false }
                        }
                    }
                }
            }
        }
    }

    val assignToday: (String?) -> Unit = { workoutId ->
        val snapshot = model.snapshot
        if (snapshot != null && !mutating) {
            val expectedAttempt = snapshot.state.records("sessions")
                .firstOrNull { it.text("date") == today.toString() && (it.text("slot")?.toIntOrNull() ?: 0) == 0 }
                ?.text("attempt")?.toIntOrNull() ?: 0
            mutating = true; error = null
            scope.launch {
                try {
                    val body = buildJsonObject {
                        put("workout_id", workoutId?.let(::JsonPrimitive) ?: JsonNull)
                        put("expected_attempt", expectedAttempt)
                    }
                    val reply = access.request("PUT", "/api/calendar/$today", body).jsonObject
                    check(reply["ok"] == JsonPrimitive(true))
                    store.refresh(access)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { error = "Couldn’t update today’s plan. Refresh and try again." }
                finally { mutating = false }
            }
        }
    }

    var pending by remember { mutableStateOf(emptyList<Pair<LocalDate, Int>>()) }
    LaunchedEffect(model.snapshot, liftingDate) {
        pending = withContext(Dispatchers.IO) { savedLiftDates(context, access.accountId) }
    }

    LaunchedEffect(incoming, openRun, model.deletionPending) {
        if (model.deletionPending) {
            accountOpen = true; calendarOpen = false; liftingDate = null; recording = false
        } else if (incoming != null) {
            when (parseMemberLink(incoming.toString())) {
                is MemberLink.Invite -> {
                    tab = "Group"; accountOpen = false; calendarOpen = false; liftingDate = null; recording = false
                }
                is MemberLink.Coach, is MemberLink.Connection -> {
                    accountOpen = true; calendarOpen = false; liftingDate = null; recording = false
                }
                null -> Unit
            }
        } else if (openRun) {
            runSteps = null; recording = true; calendarOpen = false; accountOpen = false; handled()
        }
    }

    val inner = !model.deletionPending && (recording || liftingDate != null || calendarOpen || accountOpen)
    val liftingActive = !model.deletionPending && !accountOpen && !recording && liftingDate != null
    val closeInner = {
        recording = false
        liftingDate = null
        liftingFreestyle = false
        calendarOpen = false
        accountOpen = false
    }

    BackHandler(!model.deletionPending && !confirmSignOut && (inner || tab != "Today")) {
        if (inner) closeInner() else tab = "Today"
    }

    val topTitle = when {
        model.deletionPending || accountOpen -> "Account"
        recording -> "Run"
        liftingDate != null -> "Workout"
        calendarOpen -> "Calendar"
        else -> tab
    }

    Scaffold(
        containerColor = colors.bg,
        bottomBar = {
            if (!inner && !model.deletionPending) {
                Column {
                    HorizontalDivider(thickness = 1.dp, color = colors.surface2)
                    NavigationBar(containerColor = colors.surface, tonalElevation = 0.dp) {
                        lookCTabs.forEach { destination ->
                            val selectedTab = tab == destination.key
                            NavigationBarItem(
                                selected = selectedTab,
                                onClick = { tab = destination.key },
                                icon = { TrainingGlyph(destination.icon, size = 22.dp) },
                                label = { Text(destination.label, fontWeight = FontWeight.SemiBold, fontSize = 12.sp) },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = colors.signal,
                                    selectedTextColor = colors.signal,
                                    indicatorColor = colors.signal.copy(alpha = 0.14f),
                                    unselectedIconColor = colors.muted,
                                    unselectedTextColor = colors.muted,
                                ),
                            )
                        }
                    }
                }
            }
        },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets).consumeWindowInsets(insets)) {
            // Look C Material top app bar (LiftingScreen owns its own top bar with Finish action)
            if (!liftingActive) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (inner && !model.deletionPending) {
                        IconButton(onClick = closeInner, modifier = Modifier.size(48.dp)) {
                            TrainingGlyph(
                                icon = TrainingIcon.BACK,
                                size = 22.dp,
                                tint = colors.text,
                                modifier = Modifier.semantics { contentDescription = "Back" },
                            )
                        }
                    } else {
                        Spacer(Modifier.width(12.dp))
                    }
                    Text(
                        text = topTitle,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Medium,
                        color = colors.text,
                        modifier = Modifier.weight(1f).semantics { heading() },
                    )
                    if (!model.deletionPending && !recording && liftingDate == null) {
                        if (!inner && tab == "Today") {
                            IconButton(onClick = { openCalendar(today) }, modifier = Modifier.size(48.dp)) {
                                TrainingGlyph(
                                    icon = TrainingIcon.CALENDAR,
                                    size = 22.dp,
                                    tint = colors.text,
                                    modifier = Modifier.semantics { contentDescription = "Open calendar" },
                                )
                            }
                            IconButton(
                                onClick = { showAddSheet = true },
                                enabled = model.snapshot != null,
                                modifier = Modifier.size(48.dp),
                            ) {
                                TrainingGlyph(
                                    icon = TrainingIcon.PLUS,
                                    size = 22.dp,
                                    tint = if (model.snapshot != null) colors.text else colors.dim,
                                    modifier = Modifier.semantics { contentDescription = "Add to today" },
                                )
                            }
                        } else if (!accountOpen) {
                            IconButton(
                                enabled = !model.busy,
                                onClick = { scope.launch { store.tryRefresh(access) } },
                                modifier = Modifier.size(48.dp),
                            ) {
                                TrainingGlyph(
                                    icon = TrainingIcon.REFRESH,
                                    size = 20.dp,
                                    tint = if (model.busy) colors.dim else colors.text,
                                    modifier = Modifier.semantics { contentDescription = "Refresh" },
                                )
                            }
                        }
                        if (!accountOpen) {
                            IconButton(onClick = { accountOpen = true }, modifier = Modifier.size(48.dp)) {
                                TrainingGlyph(
                                    icon = TrainingIcon.ACCOUNT,
                                    size = 22.dp,
                                    tint = colors.text,
                                    modifier = Modifier.semantics { contentDescription = "Account" },
                                )
                            }
                        }
                    }
                }
            }

            if (model.busy || mutating) {
                LinearProgressIndicator(
                    color = colors.signal,
                    trackColor = colors.surface2,
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Refreshing training" },
                )
            }

            val snapshot = model.snapshot
            val showStandaloneBanner = !liftingActive && model.message != null && (inner || tab != "Today" || snapshot == null)
            if (showStandaloneBanner) {
                model.message?.let {
                    Text(
                        text = it,
                        color = colors.text,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.fillMaxWidth().background(colors.surface2).padding(12.dp),
                    )
                }
            }

            when {
                model.deletionPending || accountOpen -> MemberScreen(
                    access = access,
                    incoming = incoming,
                    onLinkHandled = handled,
                    onSignOut = { confirmSignOut = true },
                    deletionPending = model.deletionPending,
                    deleteAccount = { store.deleteAccount(activity, access) },
                )
                recording -> RunRecorderScreen(
                    accountId = access.accountId,
                    plannedSteps = runSteps?.let { Json.parseToJsonElement(it) },
                    upload = { file, fields -> access.upload("/api/activities/recordings", file, "application/vnd.garmin.tcx+xml", fields) },
                    onSaved = { recording = false; runSteps = null; scope.launch { store.tryRefresh(access) } },
                )
                liftingDate != null -> {
                    val date = LocalDate.parse(requireNotNull(liftingDate))
                    val session = snapshot?.state?.records("sessions")?.firstOrNull {
                        it.text("date") == date.toString() && (it.text("slot")?.toIntOrNull() ?: 0) == liftingSlot
                    }
                    val isFreestyle = liftingFreestyle ||
                        session?.text("kind") == "freestyle" ||
                        isSavedFreestyleLift(context, access.accountId, date, liftingSlot)
                    val workoutId = if (isFreestyle) null else session?.text("workout_id") ?: if (liftingSlot == 0)
                        snapshot?.calendar(date, date, today)?.firstOrNull()?.workoutId else null
                    val workout = workoutId?.let { snapshot?.workoutOn(it, date) }
                    val allSets = snapshot?.state?.records("sets").orEmpty()
                    LiftingScreen(
                        accountId = access.accountId,
                        date = date,
                        slot = liftingSlot,
                        planId = snapshot?.plan?.text("id").orEmpty(),
                        planVersion = snapshot?.planVersion?.toInt() ?: 0,
                        workout = workout,
                        session = session,
                        sets = allSets.filter { it.text("session_id") == session?.text("id") },
                        certified = snapshot != null && (isFreestyle || workout != null),
                        request = request,
                        refresh = { store.refresh(access) },
                        onBack = { liftingDate = null; liftingFreestyle = false },
                        plan = snapshot?.plan,
                        observedAt = snapshot?.serverTime ?: 0L,
                        allSets = allSets,
                        freestyle = isFreestyle,
                        loadExercises = { access.request("GET", "/api/exercises").jsonArray.filterIsInstance<JsonObject>() },
                    )
                }
                calendarOpen && snapshot != null -> TrainingCalendar(
                    snapshot = snapshot,
                    today = today,
                    selected = LocalDate.parse(selected),
                    pendingTodaySlots = pending.filter { it.first == today }.map { it.second }.toSet(),
                    onDate = { selected = it.toString() },
                    startWorkout = startWorkout,
                    onRecordRun = openRunRecorder,
                    onLogActivity = openManualActivity,
                    onOpenActivityDetail = openActivityDetail,
                )
                tab == "Group" -> GroupTabScreen(access, incoming, handled)
                snapshot == null -> Column(
                    modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (!model.busy) {
                        SignalPillButton(onClick = { scope.launch { store.tryRefresh(access) } }) {
                            Text("Try again", fontWeight = FontWeight.Bold)
                        }
                    }
                    if (tab == "Today") {
                        OutlinedButton(onClick = { openRunRecorder(null) }) { Text("Record a run") }
                        pending.forEach { (date, slot) ->
                            TextButton(onClick = { openLift(date, slot) }) {
                                Text("Resume $date · workout ${slot + 1}")
                            }
                        }
                    }
                }
                tab == "Activity" -> ActivityScreen(
                    accountId = access.accountId,
                    state = snapshot.state,
                    access = access,
                    initialActivityId = pendingActivityId,
                    initialLogSport = pendingLogSport,
                    initialLogTitle = pendingLogTitle,
                    openManualLog = openManualLog,
                    onInitialConsumed = {
                        pendingActivityId = null
                        pendingLogSport = null
                        pendingLogTitle = null
                        openManualLog = false
                    },
                    refresh = { store.refresh(access) },
                )
                tab == "Plan" -> PlanScreen(access.accountId, snapshot.state, access, refresh = refreshedState)
                else -> TodayPage(
                    snapshot = snapshot,
                    today = today,
                    pending = pending,
                    bannerMessage = model.message,
                    busy = model.busy || mutating,
                    showAddSheet = showAddSheet,
                    onDismissAddSheet = { showAddSheet = false },
                    onOpenAddSheet = { showAddSheet = true },
                    onRefresh = { scope.launch { store.tryRefresh(access) } },
                    openCalendar = openCalendar,
                    openActivityTab = { tab = "Activity" },
                    openActivityDetail = openActivityDetail,
                    startWorkout = startWorkout,
                    onRecordRun = openRunRecorder,
                    onLogActivity = openManualActivity,
                    onAssignToday = assignToday,
                    onStartFreestyle = startFreestyleToday,
                    resumeLift = openLift,
                )
            }
        }
    }

    error?.let { message ->
        AlertDialog(
            onDismissRequest = { error = null },
            text = { Text(message) },
            confirmButton = { TextButton(onClick = { error = null }) { Text("OK") } },
        )
    }
    if (confirmSignOut) {
        AlertDialog(
            onDismissRequest = { confirmSignOut = false },
            title = { Text("Sign out of Très Fort?") },
            text = { Text("Your saved calendar will be removed. Pending workouts and uploads stay on this device for the next time you sign in to this account.") },
            confirmButton = {
                TextButton(onClick = { confirmSignOut = false; handled(); scope.launch { store.signOut() } }) {
                    Text("Sign out")
                }
            },
            dismissButton = { TextButton(onClick = { confirmSignOut = false }) { Text("Cancel") } },
        )
    }
}
