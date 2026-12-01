package com.nmarkspdx.tresfort

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nmarkspdx.tresfort.core.CalendarDay
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import com.nmarkspdx.tresfort.recorder.expandedSteps
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Locale
import kotlinx.serialization.json.*

internal typealias StartWorkout = (date: LocalDate, workout: JsonObject, slot: Int?) -> Unit

private val shortDayFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, MMM d")
private val shortWeekdayFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE")
private val monthYearFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("MMMM yyyy")

private fun emptyLabel(day: CalendarDay?) = when (day?.status) {
    "rest" -> "Rest day"
    "unavailable" -> "Away from training"
    "light" -> "Light training"
    "skipped" -> "Nothing planned for today"
    else -> "No training recorded"
}

private fun iconForKind(kind: WorkoutKind): TrainingIcon = when (kind) {
    WorkoutKind.LIFT -> TrainingIcon.LIFT
    WorkoutKind.RUN -> TrainingIcon.RUN
    WorkoutKind.ACTIVITY -> TrainingIcon.SPORT
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TodayPage(
    snapshot: TrainingSnapshot,
    today: LocalDate,
    pending: List<Pair<LocalDate, Int>>,
    bannerMessage: String?,
    busy: Boolean,
    showAddSheet: Boolean,
    onDismissAddSheet: () -> Unit,
    onOpenAddSheet: () -> Unit,
    onRefresh: () -> Unit,
    openCalendar: (LocalDate) -> Unit,
    openActivityTab: () -> Unit,
    openActivityDetail: (String) -> Unit,
    startWorkout: StartWorkout,
    onRecordRun: (JsonElement?) -> Unit,
    onLogActivity: (sport: String?, title: String?) -> Unit,
    onAssignToday: (workoutId: String?) -> Unit,
    onStartFreestyle: () -> Unit = {},
    resumeLift: (LocalDate, Int) -> Unit,
) {
    val colors = TresFortTheme.colors
    val pendingTodaySlots = remember(pending, today) {
        pending.filter { it.first == today }.map { it.second }.toSet()
    }
    val agendaModel = remember(snapshot, today, pendingTodaySlots) {
        TrainingAgenda(snapshot, today).buildToday(pendingTodaySlots)
    }
    val unrepresentedPending = remember(pending, today, agendaModel) {
        unrepresentedPendingCheckpoints(pending, today, agendaModel.rows)
    }
    val libraryWorkouts = remember(snapshot) {
        snapshot.plan?.records("workouts").orEmpty().filter {
            it.text("one_time_date") == null && it.text("archived_at") == null
        }
    }
    val primaryModifiable = agendaModel.day?.status !in setOf("in_progress", "completed") &&
        agendaModel.day?.primary?.text("kind") != "freestyle" &&
        snapshot.plan != null

    var choiceRow by remember(snapshot, today) { mutableStateOf<AgendaEntry?>(null) }
    var detailsEntry by remember(snapshot, today) { mutableStateOf<AgendaEntry?>(null) }
    var showChangePicker by remember(snapshot, today) { mutableStateOf(false) }

    fun runPrimaryAction(entry: AgendaEntry) {
        when (entry.action) {
            TodayRowAction.START, TodayRowAction.CONTINUE -> {
                val workout = entry.workout
                if (workout != null) startWorkout(today, workout, entry.slot)
                else if (entry.slot != null) resumeLift(today, entry.slot)
            }
            TodayRowAction.RECORD -> {
                val steps = entry.workout?.records("exercises")
                    ?.firstOrNull { it.text("exercise_id") == "ex_outdoor_run" }
                    ?.get("run_steps")
                onRecordRun(steps)
            }
            TodayRowAction.LOG -> onLogActivity(entry.sportKey, entry.title)
            TodayRowAction.NONE -> {
                if (entry.activityId != null) openActivityDetail(entry.activityId)
                else if (entry.workout != null) detailsEntry = entry
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        if (bannerMessage != null) {
            OfflineBanner(bannerMessage, busy, onRefresh)
        }

        // Section 1: Today's date kicker + unified day list card (Look C)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker(
                text = today.format(shortDayFormatter),
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.fillMaxWidth()) {
                    val rows = agendaModel.rows
                    val done = agendaModel.doneActivities
                    if (rows.isEmpty() && done.isEmpty()) {
                        // Plain card with no navy when nothing is actionable today.
                        Column(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 18.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = emptyLabel(agendaModel.day),
                                fontFamily = displayFace,
                                fontSize = 28.sp,
                                lineHeight = 30.sp,
                                color = colors.text,
                            )
                            Text(
                                text = "Add a workout, record a run, or log an activity whenever you're ready.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = colors.muted,
                            )
                        }
                        HairlineRule(inset = 16.dp)
                        AddToTodayRow(onClick = onOpenAddSheet)
                    } else {
                        val nextId = agendaModel.nextId
                        rows.forEachIndexed { index, entry ->
                            if (entry.id == nextId) {
                                UpNextHeroRow(
                                    entry = entry,
                                    onPrimary = { runPrimaryAction(entry) },
                                    onMore = { choiceRow = entry },
                                )
                            } else {
                                val ruled = index > 0 && rows[index - 1].id != nextId
                                if (ruled) HairlineRule(inset = 58.dp)
                                TodayPlanRow(
                                    entry = entry,
                                    onPrimary = { runPrimaryAction(entry) },
                                    onMore = { choiceRow = entry },
                                )
                            }
                        }
                        done.forEachIndexed { index, entry ->
                            val ruled = index > 0 || (rows.lastOrNull()?.id != nextId && rows.isNotEmpty())
                            if (ruled) HairlineRule(inset = 58.dp)
                            TodayDoneActivityRow(entry = entry, onClick = { openActivityDetail(entry.id) })
                        }
                        val ruleBeforeAdd = done.isNotEmpty() || (rows.isNotEmpty() && rows.last().id != nextId)
                        if (ruleBeforeAdd) HairlineRule(inset = 58.dp)
                        AddToTodayRow(onClick = onOpenAddSheet)
                    }
                }
            }
        }

        // Unfinished offline workouts on other dates, or today's checkpoints not represented by an actionable row
        if (unrepresentedPending.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionKicker("Saved workouts", modifier = Modifier.padding(horizontal = 4.dp))
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        unrepresentedPending.forEachIndexed { index, (date, slot) ->
                            if (index > 0) HairlineRule(inset = 16.dp)
                            val dateLabel = if (date == today) "today"
                            else date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 52.dp)
                                    .clickable { resumeLift(date, slot) }
                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "Resume $dateLabel" +
                                        if (slot == 0) "" else " · workout ${slot + 1}",
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.accent,
                                )
                                TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 16.dp, tint = colors.muted)
                            }
                        }
                    }
                }
            }
        }

        // Section 2: THIS WEEK fort tower chart directly on the page (Look C)
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SectionHeaderRow(
                title = "This week",
                actionLabel = agendaModel.weekSummary,
                onAction = openActivityTab,
            )
            WeekFortChart(
                days = agendaModel.weekDays,
                onSelectDay = openCalendar,
            )
        }

        // Section 3: COMING UP list card with Calendar › link (Look C)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionHeaderRow(
                title = "Coming up",
                actionLabel = "Calendar",
                onAction = { openCalendar(today) },
            )
            if (agendaModel.upcoming.isEmpty()) {
                Text(
                    text = "Nothing planned in the next two weeks.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.muted,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )
            } else {
                LookCCard(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        agendaModel.upcoming.forEachIndexed { index, upcomingDay ->
                            if (index > 0) HairlineRule(inset = 66.dp)
                            UpcomingDayRow(day = upcomingDay, onClick = { openCalendar(upcomingDay.date) })
                        }
                    }
                }
            }
        }
    }

    choiceRow?.let { entry ->
        TodayItemChoicesSheet(
            entry = entry,
            canModifyToday = entry.primary && primaryModifiable && !busy,
            onDismiss = { choiceRow = null },
            onPrimary = {
                choiceRow = null
                runPrimaryAction(entry)
            },
            onLog = {
                choiceRow = null
                onLogActivity(entry.sportKey, entry.title)
            },
            onDetails = {
                choiceRow = null
                detailsEntry = entry
            },
            onViewRecord = {
                choiceRow = null
                entry.activityId?.let(openActivityDetail)
            },
            onChangeToday = {
                choiceRow = null
                showChangePicker = true
            },
            onNotToday = {
                choiceRow = null
                onAssignToday(null)
            },
        )
    }

    detailsEntry?.let { entry ->
        entry.workout?.let { workout ->
            WorkoutDetailsSheet(
                workout = workout,
                actionLabel = entry.action.label,
                onDismiss = { detailsEntry = null },
                onAction = if (entry.canStart) {
                    {
                        detailsEntry = null
                        runPrimaryAction(entry)
                    }
                } else null,
            )
        }
    }

    if (showChangePicker) {
        ChangeTodaySheet(
            workouts = libraryWorkouts,
            currentWorkoutId = agendaModel.day?.workoutId,
            onDismiss = { showChangePicker = false },
            onPickWorkout = { workoutId ->
                showChangePicker = false
                onAssignToday(workoutId)
            },
            onRest = {
                showChangePicker = false
                onAssignToday(null)
            },
        )
    }

    if (showAddSheet) {
        AddToTodaySheet(
            workouts = libraryWorkouts,
            onDismiss = onDismissAddSheet,
            onRecordRun = {
                onDismissAddSheet()
                onRecordRun(null)
            },
            onLogActivity = {
                onDismissAddSheet()
                onLogActivity(null, null)
            },
            onStartFreestyle = {
                onDismissAddSheet()
                onStartFreestyle()
            },
            onAddWorkout = { workout ->
                onDismissAddSheet()
                val workoutId = workout.text("id")
                val canFillPrimary = primaryModifiable && (
                    (agendaModel.day?.workoutId == null && agendaModel.day?.primary == null) ||
                        agendaModel.day?.status == "skipped"
                    )
                when (workoutKind(workout)) {
                    WorkoutKind.RUN -> onRecordRun(
                        workout.records("exercises").firstOrNull { it.text("exercise_id") == "ex_outdoor_run" }?.get("run_steps")
                    )
                    WorkoutKind.ACTIVITY -> {
                        val title = workout.text("name")
                        val sport = title?.let(::sportForActivityName)
                        if (sport == "run") onRecordRun(null)
                        else onLogActivity(sport, title)
                    }
                    WorkoutKind.LIFT -> {
                        if (canFillPrimary && workoutId != null) onAssignToday(workoutId)
                        else startWorkout(today, workout, null)
                    }
                }
            },
        )
    }
}

@Composable
private fun OfflineBanner(message: String, busy: Boolean, onRefresh: () -> Unit) {
    val colors = TresFortTheme.colors
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = colors.surface2,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = colors.text,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRefresh, enabled = !busy) {
                Text("Refresh", color = colors.accent, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun UpNextHeroRow(
    entry: AgendaEntry,
    onPrimary: () -> Unit,
    onMore: () -> Unit,
) {
    val fontScale = LocalDensity.current.fontScale
    val stacked = fontScale >= 1.3f
    HeroContent {
        val heroColors = TresFortTheme.colors
        val kickerHead = if (entry.status == "in_progress") "In progress" else "Up next"
        val kicker = entry.scheduledMinutes?.let { "$kickerHead · ${formatScheduleTime(it)}" } ?: kickerHead
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(heroColors.hero)
                .clickable(onClick = onMore)
                .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = kicker.uppercase(),
                    color = heroColors.muted,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.6.sp,
                )
                IconButton(
                    onClick = onMore,
                    modifier = Modifier.size(44.dp),
                ) {
                    TrainingGlyph(
                        icon = TrainingIcon.MORE_VERT,
                        size = 18.dp,
                        tint = heroColors.muted,
                        modifier = Modifier.semantics { contentDescription = "More for ${entry.title}" },
                    )
                }
            }
            if (stacked) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(end = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    HeroTitleBlock(entry, heroColors, showBadge = false)
                    entry.action.label?.let { label ->
                        SignalPillButton(onClick = onPrimary, modifier = Modifier.fillMaxWidth()) {
                            Text(label, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                        }
                    }
                }
            } else {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(end = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(modifier = Modifier.weight(1f)) {
                        HeroTitleBlock(entry, heroColors, showBadge = true)
                    }
                    entry.action.label?.let { label ->
                        SignalPillButton(onClick = onPrimary) {
                            Text(label, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HeroTitleBlock(entry: AgendaEntry, heroColors: TresFortColors, showBadge: Boolean) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (showBadge) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(heroColors.heroRaised),
                contentAlignment = Alignment.Center,
            ) {
                TrainingGlyph(iconForKind(entry.kind), size = 18.dp, tint = heroColors.text)
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = entry.title,
                fontFamily = displayFace,
                fontSize = 28.sp,
                lineHeight = 30.sp,
                color = heroColors.text,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = entry.label,
                style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                fontWeight = FontWeight.Medium,
                color = heroColors.text,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun TodayPlanRow(
    entry: AgendaEntry,
    onPrimary: () -> Unit,
    onMore: () -> Unit,
) {
    val colors = TresFortTheme.colors
    val mutedRow = entry.isDone || entry.status == "skipped"
    val detailText = buildString {
        append(entry.label)
        if (!mutedRow && entry.scheduledMinutes != null) {
            append(" · ")
            append(formatScheduleTime(entry.scheduledMinutes))
        }
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 58.dp)
            .clickable(onClick = onMore)
            .padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        RowBadge(kind = entry.kind, done = entry.isDone)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = entry.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (mutedRow) colors.muted else colors.text,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = detailText,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = colors.muted,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            entry.attribution?.let { attr ->
                Text(attr, style = MaterialTheme.typography.labelSmall, color = colors.muted)
            }
        }
        entry.action.label?.let { label ->
            TextButton(
                onClick = onPrimary,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
            ) {
                Text(label, color = colors.accent, fontWeight = FontWeight.SemiBold)
            }
        }
        IconButton(onClick = onMore, modifier = Modifier.size(44.dp)) {
            TrainingGlyph(
                icon = TrainingIcon.MORE_VERT,
                size = 18.dp,
                tint = colors.muted,
                modifier = Modifier.semantics { contentDescription = "More for ${entry.title}" },
            )
        }
    }
}

@Composable
private fun TodayDoneActivityRow(entry: DoneActivityEntry, onClick: () -> Unit) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 56.dp)
            .clickable(onClick = onClick)
            .padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        RowBadge(kind = entry.kind, done = true)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                text = entry.title,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = colors.muted,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = entry.detail,
                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                color = colors.muted,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            entry.attribution?.let { attr ->
                Text(attr, style = MaterialTheme.typography.labelSmall, color = colors.muted)
            }
        }
        TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 16.dp, tint = colors.muted)
    }
}

@Composable
private fun AddToTodayRow(onClick: () -> Unit) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 52.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(modifier = Modifier.size(32.dp), contentAlignment = Alignment.Center) {
            TrainingGlyph(TrainingIcon.PLUS, size = 18.dp, tint = colors.accent)
        }
        Text(
            text = "Add to today",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = colors.accent,
        )
    }
}

@Composable
private fun RowBadge(kind: WorkoutKind, done: Boolean, size: Dp = 32.dp) {
    val colors = TresFortTheme.colors
    if (done) {
        Box(modifier = Modifier.size(size), contentAlignment = Alignment.Center) {
            TrainingGlyph(TrainingIcon.CHECK_CIRCLE, size = 22.dp, tint = colors.done)
        }
    } else {
        Box(
            modifier = Modifier
                .size(size)
                .clip(RoundedCornerShape(9.dp))
                .background(colors.surface2),
            contentAlignment = Alignment.Center,
        ) {
            TrainingGlyph(iconForKind(kind), size = 17.dp, tint = colors.accent)
        }
    }
}

@Composable
private fun HairlineRule(inset: Dp) {
    HorizontalDivider(
        modifier = Modifier.padding(start = inset),
        thickness = 1.dp,
        color = TresFortTheme.colors.surface2,
    )
}

@Composable
private fun SectionHeaderRow(
    title: String,
    actionLabel: String,
    onAction: () -> Unit,
) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        SectionKicker(title)
        Row(
            modifier = Modifier
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onAction)
                .defaultMinSize(minHeight = 36.dp)
                .padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = actionLabel,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                color = colors.accent,
            )
            TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 14.dp, tint = colors.accent)
        }
    }
}

/**
 * Look C / WeekFortView: 7 towers Monday–Sunday directly on the page (no card).
 * Trained days rise in brand fortOrange, planned days in quiet weekPlanned blue,
 * rest days stay low, and today's date is ringed in signal.
 */
@Composable
private fun WeekFortChart(
    days: List<WeekFortDay>,
    onSelectDay: (LocalDate) -> Unit,
) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        days.forEach { day ->
            val stateDesc = when (day.state) {
                WeekFortState.TRAINED -> "trained"
                WeekFortState.PLANNED -> "training planned"
                WeekFortState.REST -> "rest"
            }
            val desc = day.date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)) +
                (if (day.isToday) ", today" else "") + ": $stateDesc"
            val towerColor = when (day.state) {
                WeekFortState.TRAINED -> colors.fortOrange
                WeekFortState.PLANNED -> colors.weekPlanned
                WeekFortState.REST -> colors.surface2
            }
            val towerHeight = if (day.state == WeekFortState.REST) 6.dp else 28.dp
            Column(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(10.dp))
                    .clickable { onSelectDay(day.date) }
                    .semantics(mergeDescendants = true) { contentDescription = desc }
                    .padding(vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth().height(28.dp),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(0.72f)
                            .height(towerHeight)
                            .clip(RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp))
                            .background(towerColor),
                    )
                }
                Text(
                    text = day.date.dayOfWeek.getDisplayName(TextStyle.NARROW, Locale.getDefault()),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (day.isToday) colors.signal else colors.muted,
                )
                Box(
                    modifier = Modifier
                        .size(28.dp)
                        .then(
                            if (day.isToday) Modifier.border(2.dp, colors.signal, CircleShape)
                            else Modifier
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = day.date.dayOfMonth.toString(),
                        style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                        fontWeight = if (day.isToday) FontWeight.Bold else FontWeight.SemiBold,
                        color = if (day.isToday) colors.signal else colors.text,
                    )
                }
            }
        }
    }
}

@Composable
private fun UpcomingDayRow(day: UpcomingDay, onClick: () -> Unit) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 56.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            modifier = Modifier.width(40.dp),
            horizontalAlignment = Alignment.Start,
        ) {
            Text(
                text = day.date.format(shortWeekdayFormatter).uppercase(),
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 1.sp,
                color = colors.muted,
            )
            Text(
                text = day.date.dayOfMonth.toString(),
                style = MaterialTheme.typography.titleMedium.copy(fontFeatureSettings = "tnum"),
                fontWeight = FontWeight.SemiBold,
                color = colors.text,
            )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            day.lines.forEachIndexed { idx, line ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    RowBadge(kind = line.kind, done = false, size = 28.dp)
                    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(
                            text = line.title,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (idx == 0) FontWeight.SemiBold else FontWeight.Normal,
                            color = colors.text,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        line.detail?.let { detail ->
                            Text(
                                text = detail,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.muted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
        TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 14.dp, tint = colors.dim)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TodayItemChoicesSheet(
    entry: AgendaEntry,
    canModifyToday: Boolean,
    onDismiss: () -> Unit,
    onPrimary: () -> Unit,
    onLog: () -> Unit,
    onDetails: () -> Unit,
    onViewRecord: () -> Unit,
    onChangeToday: () -> Unit,
    onNotToday: () -> Unit,
) {
    val colors = TresFortTheme.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = colors.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = entry.title,
                fontFamily = displayFace,
                fontSize = 30.sp,
                lineHeight = 32.sp,
                color = colors.text,
            )
            Text(
                text = entry.label,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.muted,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            entry.action.label?.let { label ->
                SheetActionRow(
                    title = if (entry.action == TodayRowAction.LOG) "Log ${entry.title}" else label,
                    detail = when (entry.action) {
                        TodayRowAction.RECORD -> "Open the run recorder"
                        TodayRowAction.LOG -> "Already did it"
                        TodayRowAction.CONTINUE -> "Return to your workout"
                        else -> "Open the lifting runner"
                    },
                    icon = iconForKind(entry.kind),
                    accent = true,
                    onClick = onPrimary,
                )
            }
            if (entry.action == TodayRowAction.RECORD) {
                SheetActionRow(
                    title = "Log ${entry.title} by hand",
                    detail = "Already ran without recording",
                    icon = TrainingIcon.SPORT,
                    onClick = onLog,
                )
            }
            if (entry.workout != null) {
                SheetActionRow(
                    title = "Details",
                    detail = if (entry.kind == WorkoutKind.RUN) "Planned steps and targets" else "Exercises and targets",
                    icon = TrainingIcon.PLAN,
                    onClick = onDetails,
                )
            }
            if (entry.isDone && entry.activityId != null) {
                SheetActionRow(
                    title = "View workout record",
                    detail = "Open in Activity",
                    icon = TrainingIcon.ACTIVITY,
                    onClick = onViewRecord,
                )
            }
            if (canModifyToday) {
                HairlineRule(inset = 0.dp)
                SheetActionRow(
                    title = "Change for today",
                    detail = "Swap in another workout for today only",
                    icon = TrainingIcon.REFRESH,
                    onClick = onChangeToday,
                )
                if (entry.status != "skipped") {
                    SheetActionRow(
                        title = "Not today",
                        detail = "Set it aside for today; your week stays the same",
                        icon = TrainingIcon.CLOSE,
                        onClick = onNotToday,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChangeTodaySheet(
    workouts: List<JsonObject>,
    currentWorkoutId: String?,
    onDismiss: () -> Unit,
    onPickWorkout: (String) -> Unit,
    onRest: () -> Unit,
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
            Text("Change for today", fontFamily = displayFace, fontSize = 30.sp, color = colors.text)
            Text(
                "Changes apply to today only. Your repeating week stays the same.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
            )
            workouts.forEach { workout ->
                val id = workout.text("id") ?: return@forEach
                val isCurrent = id == currentWorkoutId
                SheetActionRow(
                    title = workout.text("name") ?: "Workout",
                    detail = if (isCurrent) "Currently scheduled" else workoutSummary(workout),
                    icon = iconForKind(workoutKind(workout)),
                    onClick = { onPickWorkout(id) },
                )
            }
            HairlineRule(inset = 0.dp)
            SheetActionRow(
                title = "Rest day (Not today)",
                detail = "Clear today's main workout",
                icon = TrainingIcon.CLOSE,
                onClick = onRest,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddToTodaySheet(
    workouts: List<JsonObject>,
    onDismiss: () -> Unit,
    onRecordRun: () -> Unit,
    onLogActivity: () -> Unit,
    onStartFreestyle: () -> Unit,
    onAddWorkout: (JsonObject) -> Unit,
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
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text("Add to today", fontFamily = displayFace, fontSize = 30.sp, color = colors.text)
            SheetActionRow(
                title = "Record a run",
                detail = "GPS, heart-rate strap and step cues",
                icon = TrainingIcon.RUN,
                onClick = onRecordRun,
            )
            SheetActionRow(
                title = "Log an activity",
                detail = "Ride, swim, soccer, yoga, or another sport",
                icon = TrainingIcon.SPORT,
                onClick = onLogActivity,
            )
            SheetActionRow(
                title = "Start freestyle lift",
                detail = "Pick exercises as you go without changing your plan",
                icon = TrainingIcon.LIFT,
                onClick = onStartFreestyle,
            )
            if (workouts.isNotEmpty()) {
                HairlineRule(inset = 0.dp)
                SectionKicker("From your plan", modifier = Modifier.padding(top = 6.dp, bottom = 2.dp))
                workouts.forEach { workout ->
                    SheetActionRow(
                        title = workout.text("name") ?: "Workout",
                        detail = workoutSummary(workout),
                        icon = iconForKind(workoutKind(workout)),
                        onClick = { onAddWorkout(workout) },
                    )
                }
            }
        }
    }
}

@Composable
private fun SheetActionRow(
    title: String,
    detail: String?,
    icon: TrainingIcon,
    accent: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = TresFortTheme.colors
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .defaultMinSize(minHeight = 52.dp)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(9.dp))
                .background(if (accent) colors.signalFill else colors.surface2),
            contentAlignment = Alignment.Center,
        ) {
            TrainingGlyph(icon, size = 18.dp, tint = if (accent) colors.onSignal else colors.accent)
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.text)
            if (!detail.isNullOrBlank()) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = colors.muted)
            }
        }
        TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 14.dp, tint = colors.dim)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TrainingCalendar(
    snapshot: TrainingSnapshot,
    today: LocalDate,
    selected: LocalDate,
    pendingTodaySlots: Set<Int> = emptySet(),
    onDate: (LocalDate) -> Unit,
    startWorkout: StartWorkout,
    onRecordRun: (JsonElement?) -> Unit,
    onLogActivity: (sport: String?, title: String?) -> Unit,
    onOpenActivityDetail: (String) -> Unit,
) {
    val colors = TresFortTheme.colors
    val month = YearMonth.from(selected)
    val days = remember(snapshot, month, today) {
        snapshot.calendar(month.atDay(1), month.atEndOfMonth(), today).associateBy { it.date }
    }
    val day = days[selected]
    val calendarAgenda = remember(snapshot, today) { TrainingAgenda(snapshot, today) }
    var details by remember(snapshot, selected) { mutableStateOf<AgendaEntry?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        LookCCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    IconButton(
                        onClick = { onDate(selected.minusMonths(1)) },
                        modifier = Modifier.size(44.dp).semantics { contentDescription = "Previous month" },
                    ) {
                        TrainingGlyph(TrainingIcon.CHEVRON_LEFT, size = 20.dp, tint = colors.accent)
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = month.format(monthYearFormatter),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.text,
                        )
                        if (selected != today) {
                            TextButton(
                                onClick = { onDate(today) },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text("Today", color = colors.signal, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    IconButton(
                        onClick = { onDate(selected.plusMonths(1)) },
                        modifier = Modifier.size(44.dp).semantics { contentDescription = "Next month" },
                    ) {
                        TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 20.dp, tint = colors.accent)
                    }
                }

                Row(Modifier.fillMaxWidth()) {
                    DayOfWeek.entries.forEach { dow ->
                        Text(
                            text = dow.getDisplayName(TextStyle.NARROW, Locale.getDefault()),
                            modifier = Modifier.weight(1f),
                            textAlign = TextAlign.Center,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Bold,
                            color = colors.muted,
                        )
                    }
                }

                val offset = month.atDay(1).dayOfWeek.value - 1
                val weeks = (offset + month.lengthOfMonth() + 6) / 7
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    (0 until weeks).forEach { week ->
                        Row(Modifier.fillMaxWidth()) {
                            (0 until 7).forEach { col ->
                                val number = week * 7 + col - offset + 1
                                if (number !in 1..month.lengthOfMonth()) {
                                    Spacer(Modifier.weight(1f))
                                } else {
                                    val date = month.atDay(number)
                                    val cell = days[date]
                                    val isSelected = date == selected
                                    val isToday = date == today
                                    val weekState = calendarAgenda.weekState(date, cell)
                                    val cellBg = when {
                                        isSelected && isToday -> colors.signalFill
                                        isSelected -> colors.accent
                                        else -> Color.Transparent
                                    }
                                    val cellText = when {
                                        isSelected && isToday -> colors.onSignal
                                        isSelected -> colors.onAccent
                                        isToday -> colors.signal
                                        else -> colors.text
                                    }
                                    val dotColor = when {
                                        weekState == WeekFortState.REST -> null
                                        isSelected -> cellText
                                        weekState == WeekFortState.TRAINED -> colors.fortOrange
                                        weekState == WeekFortState.PLANNED -> colors.weekPlanned
                                        else -> null
                                    }
                                    Column(
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 48.dp)
                                            .padding(2.dp)
                                            .clip(RoundedCornerShape(12.dp))
                                            .background(cellBg)
                                            .then(
                                                if (isToday && !isSelected) Modifier.border(2.dp, colors.signal, RoundedCornerShape(12.dp))
                                                else Modifier
                                            )
                                            .clickable { onDate(date) }
                                            .clearAndSetSemantics {
                                                contentDescription = date.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)) +
                                                    ", " + calendarAgenda.dateLabel(date, cell)
                                                this.selected = isSelected
                                                onClick { onDate(date); true }
                                            }
                                            .padding(vertical = 6.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Text(
                                            text = number.toString(),
                                            style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                                            color = cellText,
                                            fontWeight = if (isToday || isSelected) FontWeight.Bold else FontWeight.Medium,
                                        )
                                        if (dotColor != null) {
                                            Box(Modifier.size(5.dp).clip(CircleShape).background(dotColor))
                                        } else {
                                            Spacer(Modifier.size(5.dp))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionKicker(
                text = selected.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)),
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            val entries = calendarAgenda.entries(selected, day, pendingTodaySlots)
            LookCCard(modifier = Modifier.fillMaxWidth()) {
                if (entries.isEmpty()) {
                    Text(
                        text = emptyLabel(day),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                        modifier = Modifier.padding(16.dp),
                    )
                } else {
                    Column(Modifier.fillMaxWidth()) {
                        entries.forEachIndexed { index, entry ->
                            if (index > 0) HairlineRule(inset = 58.dp)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 56.dp)
                                    .clickable(enabled = entry.workout != null || entry.activityId != null) {
                                        if (entry.workout != null) details = entry
                                        else entry.activityId?.let(onOpenActivityDetail)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                RowBadge(kind = entry.kind, done = entry.isDone)
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = entry.title,
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = if (entry.isDone || entry.status == "skipped") colors.muted else colors.text,
                                    )
                                    Text(
                                        text = entry.label,
                                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                        color = colors.muted,
                                    )
                                }
                                if (entry.workout != null || entry.activityId != null) {
                                    TrainingGlyph(TrainingIcon.CHEVRON_RIGHT, size = 16.dp, tint = colors.dim)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    details?.let { entry ->
        entry.workout?.let { workout ->
            WorkoutDetailsSheet(
                workout = workout,
                actionLabel = entry.action.label,
                onDismiss = { details = null },
                onAction = if (entry.canStart) {
                    {
                        details = null
                        when (entry.action) {
                            TodayRowAction.START, TodayRowAction.CONTINUE -> startWorkout(selected, workout, entry.slot)
                            TodayRowAction.RECORD -> onRecordRun(
                                workout.records("exercises").firstOrNull { it.text("exercise_id") == "ex_outdoor_run" }?.get("run_steps")
                            )
                            TodayRowAction.LOG -> onLogActivity(entry.sportKey, entry.title)
                            TodayRowAction.NONE -> Unit
                        }
                    }
                } else null,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WorkoutDetailsSheet(
    workout: JsonObject,
    actionLabel: String?,
    onDismiss: () -> Unit,
    onAction: (() -> Unit)?,
) {
    val colors = TresFortTheme.colors
    val slots = workout.records("exercises")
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
                text = workout.text("name") ?: "Workout",
                fontFamily = displayFace,
                fontSize = 32.sp,
                lineHeight = 34.sp,
                color = colors.text,
            )
            workout.text("notes")?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.muted)
            }
            if (slots.isEmpty()) {
                Text(
                    text = "Activity with no prescribed sets — log it when done.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.muted,
                )
            } else {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = colors.bg,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.fillMaxWidth()) {
                        slots.forEachIndexed { index, slot ->
                            if (index > 0) HairlineRule(inset = 14.dp)
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Text(
                                    text = slot.text("exercise_name") ?: "Exercise",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.text,
                                )
                                if (slot.text("exercise_id") == "ex_outdoor_run") {
                                    val steps = runCatching { expandedSteps(slot["run_steps"]) }.getOrDefault(emptyList())
                                    if (steps.isNotEmpty()) {
                                        steps.forEachIndexed { idx, step ->
                                            Text(
                                                text = "${idx + 1}. ${step.instruction}",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.muted,
                                            )
                                        }
                                    } else {
                                        Text(
                                            text = runWorkoutSummary(workout),
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.muted,
                                        )
                                    }
                                } else {
                                    val reps = slot.text("target_reps_max")?.let { "${slot.text("target_reps")}–$it reps" }
                                        ?: slot.text("target_reps")?.let { "$it reps" }
                                    val target = slot.text("target_duration_s")?.let { "$it sec" } ?: reps
                                    val summary = listOfNotNull(
                                        slot.text("target_sets")?.let { "$it sets" },
                                        target,
                                        slot.text("target_weight")?.let { "$it ${slot.text("target_weight_unit") ?: "lb"}" },
                                        if (slot.text("is_warmup") in setOf("1", "true")) "Warm-up" else null,
                                    )
                                    Text(
                                        text = summary.joinToString(" · "),
                                        style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"),
                                        color = colors.muted,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (onAction != null && actionLabel != null) {
                SignalPillButton(onClick = onAction, modifier = Modifier.fillMaxWidth()) {
                    Text(actionLabel, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                }
            }
            TextButton(onClick = onDismiss, modifier = Modifier.align(Alignment.End)) {
                Text("Close", color = colors.accent, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}
