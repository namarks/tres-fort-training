package com.nmarkspdx.tresfort.recorder

import android.Manifest
import android.annotation.SuppressLint
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.*
import android.location.*
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.*
import android.speech.tts.TextToSpeech
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow

class RunRecordingService : Service(), LocationListener, SensorEventListener {
    private val thread = HandlerThread("Run recorder")
    private lateinit var worker: Handler
    private lateinit var store: RunStore
    private var engine: RunEngine? = null
    private var strap: HeartStrap? = null
    private var speech: TextToSpeech? = null
    private var tones: ToneGenerator? = null
    private var lastNotification = 0L

    override fun onCreate() {
        super.onCreate()
        thread.start(); worker = Handler(thread.looper)
        store = RunStore.of(this)
        requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(
            NotificationChannel(CHANNEL, "Run recording", NotificationManager.IMPORTANCE_LOW)
        )
        speech = TextToSpeech(applicationContext) {}
        tones = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 45) }.getOrNull()
    }

    override fun onBind(intent: Intent?) = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val input = intent ?: run { stopSelfResult(startId); return START_NOT_STICKY }
        val owner = input.getStringExtra("owner")
        val id = input.getStringExtra("id")
        val action = input.action
        if (owner == null || id == null || action == null || !valid(owner, input.getStringExtra("permit"))) {
            if (engine == null) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val connected = input.getBooleanExtra("strap", false) && (Build.VERSION.SDK_INT < 31 ||
                    checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED)
                val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION or
                    (if (connected) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0)
                startForeground(NOTIFICATION, notification(null), types)
            } else startForeground(NOTIFICATION, notification(null))
        } catch (_: SecurityException) {
            errors.value = owner to "Location permission is needed to record."
            stopSelfResult(startId); return START_NOT_STICKY
        }
        worker.post {
            if (!valid(owner, input.getStringExtra("permit"))) {
                if (engine == null) stopSelfResult(startId)
                return@post
            }
            runCatching { command(owner, id, action) }.onFailure { failed(owner) }
        }
        return START_NOT_STICKY
    }

    @SuppressLint("MissingPermission")
    private fun command(owner: String, id: String, action: String) {
        val row = store.get(owner, id)
        if (row == null || row.phase == RunPhase.FINISHED || (engine != null && engine?.run?.id != id)) {
            if (engine == null) stopSelf()
            return
        }
        val now = SystemClock.elapsedRealtime()
        if (engine == null) {
            // A killed process has no moving clock. Restart from the last committed point
            // and create a new track; the intervening time and distance never count.
            val recovered = when (row.phase) {
                RunPhase.RECOVERY -> row.copy(phase = RunPhase.FINISHED)
                else -> row.copy(phase = RunPhase.PAUSED, lastEvent = if (action == FINISH) row.lastEvent else maxOf(row.lastEvent + 1, System.currentTimeMillis()))
            }
            if (recovered.phase == RunPhase.FINISHED) { store.save(recovered); stopSelf(); return }
            engine = RunEngine(recovered, now).apply {
                announcement = { message -> speech?.speak(message, TextToSpeech.QUEUE_ADD, null, UUID.randomUUID().toString()) }
                beep = { tones?.startTone(ToneGenerator.TONE_PROP_BEEP, 130) }
            }
            active.value = owner to id
            instance = this
            errors.value = null
            if (action != FINISH) {
                val location = requireNotNull(getSystemService(LocationManager::class.java))
                check(location.isProviderEnabled(LocationManager.GPS_PROVIDER))
                location.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this, worker.looper)
                val sensors = requireNotNull(getSystemService(SensorManager::class.java))
                sensors.getDefaultSensor(Sensor.TYPE_PRESSURE)?.let { sensors.registerListener(this, it, SensorManager.SENSOR_DELAY_NORMAL, worker) }
                row.strap?.let { address ->
                    strap = HeartStrap(this) { bpm -> worker.post {
                        engine?.heartRate(SystemClock.elapsedRealtime(), bpm)
                    } }.also { runCatching { it.connect(address) } }
                }
                worker.removeCallbacks(ticker); worker.postDelayed(ticker, 1000)
            }
        }
        val e = engine ?: return
        when (action) {
            RESUME -> {
                e.resume(now)
                if (e.run.movingMs == 0L) e.run.step?.let { e.announcement(it.instruction) }
            }
            PAUSE -> e.pause(now)
            SKIP -> if (e.run.phase == RunPhase.RUNNING) { e.tick(now); e.nextStep("skipped") }
            FINISH -> if (e.run.phase == RunPhase.RECOVERY) e.finishRecovery() else e.finish(now)
        }
        persist()
    }

    private val ticker = object : Runnable {
        override fun run() {
            val e = engine ?: return
            runCatching {
                e.tick(SystemClock.elapsedRealtime()); persist()
                if (engine != null) worker.postDelayed(this, 1000)
            }.onFailure { failed(e.run.owner) }
        }
    }
    private fun persist(point: RunPoint? = null) {
        val e = engine ?: return
        store.save(e.run, point)
        bpm.value = e.currentHr(SystemClock.elapsedRealtime())
        if (e.run.phase == RunPhase.FINISHED) stopCapture() else if (SystemClock.elapsedRealtime() - lastNotification >= 5000) {
            lastNotification = SystemClock.elapsedRealtime()
            requireNotNull(getSystemService(NotificationManager::class.java)).notify(NOTIFICATION, notification(e.run))
        }
    }
    override fun onLocationChanged(l: Location) {
        val e = engine ?: return
        runCatching {
            val point = e.position(SystemClock.elapsedRealtime(), Fix(l.elapsedRealtimeNanos / 1_000_000,
                l.latitude, l.longitude, if (l.hasAltitude()) l.altitude else null,
                if (l.hasAccuracy()) l.accuracy else Float.POSITIVE_INFINITY, if (l.hasSpeed()) l.speed.toDouble() else null))
            if (point != null) persist(point)
        }.onFailure { failed(e.run.owner) }
    }
    override fun onProviderDisabled(provider: String) {
        val e = engine ?: return
        if (provider == LocationManager.GPS_PROVIDER) {
            e.pause(SystemClock.elapsedRealtime())
            errors.value = e.run.owner to "GPS was turned off. Resume when location is available."
            runCatching { persist() }.onFailure { failed(e.run.owner) }
        }
    }
    @Deprecated("Required on API 28")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onSensorChanged(event: SensorEvent) { if (event.sensor.type == Sensor.TYPE_PRESSURE) engine?.pressure(event.values[0]) }
    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    private fun notification(run: Run?): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.setAction(OPEN)
        val text = when(run?.phase) {
            RunPhase.PAUSED, RunPhase.AUTO_PAUSED -> "Paused"
            RunPhase.RECOVERY -> "Measuring recovery heart rate"
            else -> "Recording"
        }
        return Notification.Builder(this, CHANNEL).setContentTitle("Très Fort run")
            .setContentText(text).setSmallIcon(android.R.drawable.ic_menu_compass)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setOngoing(true)
            .apply { if (launch != null) setContentIntent(PendingIntent.getActivity(this@RunRecordingService, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)) }
            .build()
    }
    private fun failed(owner: String) {
        errors.value = owner to "Recording stopped. Check location and storage, then reopen your run to resume or finish."
        stopCapture()
    }
    private fun stopCapture() {
        stopInputs()
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf()
    }
    private fun stopInputs() {
        worker.removeCallbacks(ticker)
        runCatching { requireNotNull(getSystemService(LocationManager::class.java)).removeUpdates(this) }
        requireNotNull(getSystemService(SensorManager::class.java)).unregisterListener(this)
        strap?.close(); strap = null; engine = null
        if (instance === this) { instance = null; active.value = null; bpm.value = null }
    }
    override fun onDestroy() {
        worker.post {
            stopInputs(); speech?.shutdown(); tones?.release()
            thread.quitSafely()
        }
        super.onDestroy()
    }
    companion object {
        private const val CHANNEL = "outdoor-runs"
        private const val NOTIFICATION = 17931
        const val OPEN = "com.nmarkspdx.tresfort.OPEN_RUN_RECORDER"
        internal const val RESUME = "resume"
        internal const val PAUSE = "pause"
        internal const val SKIP = "skip"
        internal const val FINISH = "finish"
        internal val active = MutableStateFlow<Pair<String,String>?>(null)
        internal val bpm = MutableStateFlow<Int?>(null)
        internal val errors = MutableStateFlow<Pair<String,String>?>(null)
        @Volatile private var instance: RunRecordingService? = null
        private val permits = mutableMapOf<String,String>()
        @Synchronized private fun valid(owner: String, permit: String?) = permit != null && permits[owner] == permit
        @Synchronized internal fun send(context: Context, run: Run, action: String) {
            val permit = permits.getOrPut(run.owner) { UUID.randomUUID().toString() }
            context.startForegroundService(Intent(context, RunRecordingService::class.java).setAction(action)
                .putExtra("owner", run.owner).putExtra("id", run.id).putExtra("permit",permit).putExtra("strap",run.strap != null))
        }
        fun deleteAccount(context: Context, accountId: String) {
            suspendAccount(context, accountId)
            RunStore.of(context).deleteAccount(accountId)
        }
        @Synchronized fun suspendAccount(@Suppress("UNUSED_PARAMETER") context: Context, accountId: String) {
            permits.remove(accountId)
            val service = instance ?: return
            service.worker.post {
                val e = service.engine ?: return@post
                if (e.run.owner != accountId) return@post
                runCatching {
                    if (e.run.phase == RunPhase.RECOVERY) e.finishRecovery() else e.pause(SystemClock.elapsedRealtime())
                    service.store.save(e.run)
                }
                service.stopCapture()
            }
        }
    }
}
