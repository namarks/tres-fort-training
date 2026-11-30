package com.nmarkspdx.tresfort.reminders

import android.Manifest
import android.app.NotificationManager
import android.app.TimePickerDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun ReminderSettings(accountId: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var settings by remember(accountId) { mutableStateOf(TrainingReminders.preferences(context, accountId)) }
    var pending by remember(accountId) { mutableStateOf<ReminderTimes?>(null) }
    var denied by remember { mutableStateOf(false) }
    fun commit(next: ReminderTimes) {
        settings = next
        scope.launch { withContext(Dispatchers.IO) { TrainingReminders.save(context, accountId, next) } }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val next = pending
        pending = null
        denied = !granted
        if (granted && next != null) commit(next)
    }
    fun toggle(next: ReminderTimes, enabling: Boolean) {
        denied = false
        if (enabling && Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pending = next
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else if (enabling && context.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() != true) {
            denied = true
        } else commit(next)
    }

    Text("Reminders", style = MaterialTheme.typography.titleMedium)
    ReminderToggle("Workout reminders", settings.scheduled) {
        toggle(settings.copy(scheduled = it), it)
    }
    if (settings.scheduled) {
        ReminderClock(context, "Default workout time", settings.morning) { commit(settings.copy(morning = it)) }
        Text("Workouts with a scheduled time remind you then.", style = MaterialTheme.typography.bodySmall)
    }
    ReminderToggle("Evening reminder for untimed training", settings.evening) {
        toggle(settings.copy(evening = it), it)
    }
    if (settings.evening) ReminderClock(context, "Evening reminder", settings.eveningAt) {
        commit(settings.copy(eveningAt = it))
    }
    if (denied) {
        Text("Allow notifications in Android settings to receive reminders.")
        TextButton(onClick = {
            context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
        }) { Text("Open notification settings") }
    }
}

@Composable
private fun ReminderToggle(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f))
        Switch(checked, onCheckedChange = onChange)
    }
}

@Composable
private fun ReminderClock(context: Context, label: String, minutes: Int, change: (Int) -> Unit) {
    val display = LocalTime.of(minutes / 60, minutes % 60).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
    OutlinedButton(onClick = {
        TimePickerDialog(context, { _, hour, minute -> change(hour * 60 + minute) },
            minutes / 60, minutes % 60, android.text.format.DateFormat.is24HourFormat(context)).show()
    }) { Text("$label · $display") }
}
