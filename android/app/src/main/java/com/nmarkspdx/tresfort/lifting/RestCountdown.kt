package com.nmarkspdx.tresfort.lifting

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Android renders the countdown while the app sleeps. Rest time is also stored in the journal. */
@SuppressLint("MissingPermission")
internal fun showRest(context: Context, scope: LiftScope, until: Long) {
    val service = context.getSystemService(NotificationManager::class.java)
    val tag = "${scope.account}/${scope.date}/${scope.slot}"
    val duration = until - System.currentTimeMillis()
    if (duration <= 0) { service.cancel(tag, 3); return }
    if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
    val channel = "lift-rest"
    service.createNotificationChannel(NotificationChannel(channel, "Workout rests", NotificationManager.IMPORTANCE_LOW))
    val alert = Notification.Builder(context, channel)
        .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
        .setContentTitle("Workout rest")
        .setWhen(until).setUsesChronometer(true).setChronometerCountDown(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setOnlyAlertOnce(true).setTimeoutAfter(duration).build()
    service.notify(tag, 3, alert)
}
