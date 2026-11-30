package com.nmarkspdx.tresfort.reminders

import android.Manifest
import android.app.*
import android.appwidget.*
import android.content.*
import android.content.pm.PackageManager
import android.os.Build
import android.widget.RemoteViews
import com.nmarkspdx.tresfort.MainActivity
import com.nmarkspdx.tresfort.R
import com.nmarkspdx.tresfort.SessionStorage
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.*
import java.util.concurrent.Executors
import kotlinx.serialization.json.*

internal object TrainingReminders {
    private const val channel = "training-reminders"
    private const val notificationId = 360
    private const val alarmAction = "com.nmarkspdx.tresfort.TRAINING_REMINDER"
    private const val immutable = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT

    fun preferences(context: Context, accountId: String): ReminderTimes {
        val values = context.getSharedPreferences("training_reminders", Context.MODE_PRIVATE)
        return ReminderTimes(values.getBoolean("${accountId}_scheduled", false),
            values.getInt("${accountId}_morning", 420).coerceIn(0, 1439),
            values.getBoolean("${accountId}_evening", false),
            values.getInt("${accountId}_eveningAt", 1080).coerceIn(0, 1439))
    }

    @Synchronized fun save(context: Context, accountId: String, times: ReminderTimes) {
        if (owner(SessionStorage(context)) != accountId) return
        val values = context.getSharedPreferences("training_reminders", Context.MODE_PRIVATE)
        values.edit().putBoolean("${accountId}_scheduled", times.scheduled)
            .putInt("${accountId}_morning", times.morning).putBoolean("${accountId}_evening", times.evening)
            .putInt("${accountId}_eveningAt", times.eveningAt).apply()
        refresh(context)
    }

    @Synchronized fun deleteAccount(context: Context, accountId: String) {
        val settings = context.getSharedPreferences("training_reminders", Context.MODE_PRIVATE)
        settings.edit().remove("${accountId}_scheduled").remove("${accountId}_morning")
            .remove("${accountId}_evening").remove("${accountId}_eveningAt").apply()
    }

    private fun owner(storage: SessionStorage): String? = runCatching {
        val login = storage.read("login")
        if (login?.get("deletion_key") != null) null else (login?.get("id") as? JsonPrimitive)?.contentOrNull
    }.getOrNull()

    private fun launcher(context: Context): PendingIntent = PendingIntent.getActivity(context, 360,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP), immutable)

    private fun alarm(context: Context, id: String?, at: Long) = PendingIntent.getBroadcast(context, 360,
        Intent(context, TrainingReminderReceiver::class.java).setAction(alarmAction)
            .putExtra("account", id).putExtra("at", at), immutable)

    /** Called on IO after the authenticated account's state changes, and by system receivers.
     * An alarm checks the saved login and current agenda again before showing anything. */
    @Synchronized fun refresh(context: Context, delivery: Intent? = null) {
        // The widget host and notification service are best-effort local displays.
        // A launcher or policy failure cannot roll back a durable sync or logout.
        try { deliver(context, delivery) } catch (_: RuntimeException) { }
    }

    private fun deliver(context: Context, delivery: Intent?) {
        val app = context.applicationContext
        val alarms = app.getSystemService(AlarmManager::class.java) ?: return
        val notifications = app.getSystemService(NotificationManager::class.java) ?: return
        val storage = SessionStorage(app)
        val id = owner(storage)
        val settings = app.getSharedPreferences("training_reminders", Context.MODE_PRIVATE)
        if (settings.getString("active_owner", null) != id || id == null) {
            notifications.cancel(notificationId)
            settings.edit().putString("active_owner", id).remove("delivered").apply()
        }
        val manager = AppWidgetManager.getInstance(app)
        val widgets = manager.getAppWidgetIds(ComponentName(app, TodayWidget::class.java))
        val times = id?.let { preferences(app, it) } ?: ReminderTimes()
        if (!times.scheduled && !times.evening) {
            notifications.cancel(notificationId)
            alarms.cancel(alarm(app, id, 0))
            if (widgets.isEmpty()) return
        }
        val now = ZonedDateTime.now()
        val data = runCatching {
            val snapshot = id?.let { user -> storage.read("state_" + user)?.let { TrainingSnapshot.restore(user, it) } }
            agenda(snapshot, now, times)
        }.getOrElse { Agenda("Open Très Fort", emptyList()) }
        if (widgets.isNotEmpty()) {
            val views = RemoteViews(app.packageName, R.layout.today_widget)
            views.setTextViewText(R.id.widget_summary, data.summary)
            views.setOnClickPendingIntent(R.id.widget_root, launcher(app))
            manager.updateAppWidget(widgets, views)
        }
        val current = now.toInstant().toEpochMilli()
        val at = delivery?.getLongExtra("at", 0) ?: 0
        val allowed = id != null && notifications.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 33 ||
            app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
        if (allowed && delivery?.action == alarmAction && delivery.getStringExtra("account") == id &&
            at in data.alerts && current - at in 0..7_200_000L &&
            settings.getLong("delivered", -1L) != at) {
            notifications.createNotificationChannel(NotificationChannel(channel, "Training reminders", NotificationManager.IMPORTANCE_DEFAULT))
            val notification = Notification.Builder(app, channel)
                .setSmallIcon(R.drawable.ic_training_notification)
                .setContentTitle("Très Fort").setContentText("Open Today to review your training.")
                .setVisibility(Notification.VISIBILITY_SECRET).setAutoCancel(true).setContentIntent(launcher(app)).build()
            if (Build.VERSION.SDK_INT < 33 || app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
                notifications.notify(notificationId, notification)
                settings.edit().putLong("delivered", at).apply()
            }
        }
        val next = if (allowed) data.alerts.firstOrNull { it > current } else null
        val request = alarm(app, id, next ?: 0)
        if (next != null) alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, request)
        else alarms.cancel(request)
    }
}

private val deliveries = Executors.newSingleThreadExecutor()
private fun BroadcastReceiver.refreshAsync(context: Context, intent: Intent? = null) {
    val result = goAsync()
    deliveries.execute {
        try { TrainingReminders.refresh(context, intent) } finally { result.finish() }
    }
}

class TrainingReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = refreshAsync(context, intent)
}

class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = refreshAsync(context)
}
