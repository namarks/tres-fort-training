package com.nmarkspdx.tresfort.recorder

import android.Manifest
import android.annotation.SuppressLint
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.hardware.*
import android.location.*
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import android.os.*
import android.speech.tts.TextToSpeech
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow

private data class Capture(val permit: RunPermit, val id: String)

class RunRecordingService : Service() {
    private val thread = HandlerThread("Run recorder")
    private lateinit var worker: Handler
    private lateinit var store: RunStore
    private var engine: RunEngine? = null
    @Volatile private var capture: Capture? = null
    private var locations: LocationListener? = null
    private var pressure: SensorEventListener? = null
    private var motion: SensorEventListener? = null
    private val motionAccumulator = RunMotionAccumulator()
    private var strap: HeartStrap? = null
    private var speech: TextToSpeech? = null
    private var tones: ToneGenerator? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastWakeLockRefresh = 0L
    private var lastNotification = 0L
    private var lastSavedRun: Run? = null
    private var lastFlushMs = 0L

    override fun onCreate() {
        super.onCreate()
        thread.start()
        worker = Handler(thread.looper)
        store = RunStore.of(this)
        requireNotNull(getSystemService(NotificationManager::class.java)).createNotificationChannel(
            NotificationChannel(CHANNEL, "Run recording", NotificationManager.IMPORTANCE_LOW),
        )
        wakeLock = getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tresfort:run-recorder")
            ?.apply { setReferenceCounted(false) }
        speech = TextToSpeech(applicationContext) {}
        tones = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 45) }.getOrNull()
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val input = intent ?: run { stopSelfResult(startId); return START_NOT_STICKY }
        val owner = input.getStringExtra("owner")
        val generation = input.getStringExtra("permit")
        val id = input.getStringExtra("id")
        val action = input.action
        if (owner == null || generation == null || id == null || action == null) {
            if (capture == null) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        val intended = Capture(RunPermit(owner, generation), id)
        if (!ownership.accepts(intended.permit)) {
            if (capture == null) stopSelfResult(startId)
            return START_NOT_STICKY
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val connected = input.getBooleanExtra("strap", false) && (Build.VERSION.SDK_INT < 31 ||
                    checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED)
                val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION or
                    (if (connected) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0)
                startForeground(NOTIFICATION, notification(intended, null), types)
            } else startForeground(NOTIFICATION, notification(intended, null))
        } catch (_: SecurityException) {
            errors.value = owner to "Location permission is needed to record."
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        worker.post {
            val admitted = ownership.whileCurrent(intended.permit) {
                runCatching { command(intended, action) }.onFailure { failed(owner) }
            }
            if (!admitted && capture == null) stopSelfResult(startId)
        }
        return START_NOT_STICKY
    }

    @SuppressLint("MissingPermission")
    private fun command(intended: Capture, action: String) {
        val owner = intended.permit.owner
        val id = intended.id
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
                else -> row.paused(RunPhase.PAUSED, if (action == FINISH) row.lastEvent else maxOf(row.lastEvent + 1, System.currentTimeMillis()))
            }
            if (recovered.phase == RunPhase.FINISHED) {
                store.save(recovered)
                stopSelf()
                return
            }
            lastSavedRun = null
            lastFlushMs = 0L
            engine = RunEngine(recovered, now).apply {
                announcement = { message -> speech?.speak(message, TextToSpeech.QUEUE_ADD, null, UUID.randomUUID().toString()) }
                beep = { tones?.startTone(ToneGenerator.TONE_PROP_BEEP, 130) }
            }
            capture = intended
            instance = this
            active.value = owner to id
            liveRun.value = recovered
            errors.value = null
            if (action != FINISH) {
                val location = requireNotNull(getSystemService(LocationManager::class.java))
                check(location.isProviderEnabled(LocationManager.GPS_PROVIDER))
                locations = object : LocationListener {
                    override fun onLocationChanged(location: Location) = withCapture(intended) { e ->
                        val phase = e.run.phase
                        val point = e.position(
                            SystemClock.elapsedRealtime(),
                            Fix(
                                location.elapsedRealtimeNanos / 1_000_000,
                                location.latitude,
                                location.longitude,
                                if (location.hasAltitude()) location.altitude else null,
                                if (location.hasAccuracy()) location.accuracy else Float.POSITIVE_INFINITY,
                                if (location.hasSpeed()) location.speed.toDouble() else null,
                            ),
                        )
                        if (point != null || phase != e.run.phase) persist(point = point, force = phase != e.run.phase)
                    }

                    override fun onProviderDisabled(provider: String) = withCapture(intended) { e ->
                        if (provider == LocationManager.GPS_PROVIDER) {
                            e.pause(SystemClock.elapsedRealtime())
                            errors.value = owner to "GPS was turned off. Resume when location is available."
                            persist(force = true)
                        }
                    }

                    @Deprecated("Required on API 28")
                    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                    override fun onProviderEnabled(provider: String) {}
                }.also { location.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, it, worker.looper) }
                val sensors = requireNotNull(getSystemService(SensorManager::class.java))
                sensors.getDefaultSensor(Sensor.TYPE_PRESSURE)?.let { sensor ->
                    pressure = object : SensorEventListener {
                        override fun onSensorChanged(event: SensorEvent) = withCapture(intended) { it.pressure(event.values[0]) }
                        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
                    }.also { sensors.registerListener(it, sensor, SensorManager.SENSOR_DELAY_NORMAL, worker) }
                }
                sensors.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)?.let { sensor ->
                    motionAccumulator.reset()
                    motion = object : SensorEventListener {
                        override fun onSensorChanged(event: SensorEvent) {
                            val sample = motionAccumulator.add(
                                event.values[0].toDouble(),
                                event.values[1].toDouble(),
                                event.values[2].toDouble(),
                                event.timestamp,
                                SystemClock.elapsedRealtime(),
                            ) ?: return
                            withCapture(intended) { it.motion(sample) }
                        }
                        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
                    }.also { sensors.registerListener(it, sensor, MOTION_SAMPLING_US, worker) }
                }
                row.strap?.let { address ->
                    strap = HeartStrap(this) { bpm ->
                        worker.post {
                            withCapture(intended) { it.heartRate(SystemClock.elapsedRealtime(), bpm) }
                        }
                    }.also { runCatching { it.connect(address) } }
                }
                worker.removeCallbacks(ticker)
                worker.postDelayed(ticker, 1000)
            }
        }
        val e = engine ?: return
        when (action) {
            RESUME -> {
                e.resume(now)
                if (e.run.movingMs == 0L && e.run.speakSplits) e.run.step?.let { e.announcement(it.instruction) }
            }
            PAUSE -> e.pause(now)
            SKIP -> if (e.run.phase == RunPhase.RUNNING) {
                e.tick(now)
                e.nextStep("skipped")
            }
            FINISH -> if (e.run.phase == RunPhase.RECOVERY) e.finishRecovery() else e.finish(now)
        }
        persist(force = true)
    }

    private val ticker = object : Runnable {
        override fun run() {
            val intended = capture ?: return
            withCapture(intended) { e ->
                e.tick(SystemClock.elapsedRealtime())
                persist(force = false)
                if (engine != null) worker.postDelayed(this, 1000)
            }
        }
    }

    private fun syncWakeLock(phase: RunPhase, nowElapsed: Long) {
        val wl = wakeLock ?: return
        if (needsRunWakeLock(phase)) {
            if (!wl.isHeld || nowElapsed - lastWakeLockRefresh >= RUN_WAKELOCK_REFRESH_MS) {
                runCatching { wl.acquire(RUN_WAKELOCK_TIMEOUT_MS) }
                lastWakeLockRefresh = nowElapsed
            }
        } else if (wl.isHeld) {
            runCatching { wl.release() }
        }
    }

    private fun releaseWakeLock() {
        wakeLock?.let { wl ->
            if (wl.isHeld) runCatching { wl.release() }
        }
    }

    private fun persist(point: RunPoint? = null, force: Boolean = false) {
        val e = engine ?: return
        val nowElapsed = SystemClock.elapsedRealtime()
        syncWakeLock(e.run.phase, nowElapsed)
        liveRun.value = e.run
        val hrNow = e.currentHr(nowElapsed)
        val paceNow = e.currentPaceSecondsPerUnit(nowElapsed)
        bpm.value = hrNow
        currentPaceSecPerUnit.value = paceNow
        val shouldFlush = shouldFlushRunCheckpoint(
            lastSaved = lastSavedRun,
            current = e.run,
            point = point,
            force = force || e.run.phase == RunPhase.FINISHED,
            nowElapsedMs = nowElapsed,
            lastFlushElapsedMs = lastFlushMs,
        )
        if (shouldFlush) {
            store.save(e.run, point)
            lastSavedRun = e.run
            lastFlushMs = nowElapsed
        }
        if (e.run.phase == RunPhase.FINISHED) {
            stopCapture()
        } else if (force || nowElapsed - lastNotification >= 5000) {
            lastNotification = nowElapsed
            requireNotNull(getSystemService(NotificationManager::class.java))
                .notify(NOTIFICATION, notification(requireNotNull(capture), e.run, paceNow, hrNow))
        }
    }

    private fun withCapture(intended: Capture, work: (RunEngine) -> Unit) {
        ownership.whileCurrent(intended.permit) {
            if (capture === intended) engine?.let { e -> runCatching { work(e) }.onFailure { failed(e.run.owner) } }
        }
    }

    private fun notification(
        intended: Capture,
        run: Run?,
        paceSecPerUnit: Double? = null,
        heartRate: Int? = null,
    ): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.setAction(OPEN)?.apply {
            putExtra("owner", intended.permit.owner)
            putExtra("permit", intended.permit.generation)
            putExtra("id", intended.id)
            data = Uri.Builder().scheme("tresfort-recorder").authority("run")
                .appendPath(intended.permit.generation).appendPath(intended.id).build()
        }
        val content = formatRunNotification(run, paceSecPerUnit, heartRate)
        return Notification.Builder(this, CHANNEL)
            .setContentTitle(content.title)
            .setContentText(content.text)
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .apply {
                if (launch != null) {
                    setContentIntent(
                        PendingIntent.getActivity(
                            this@RunRecordingService,
                            0,
                            launch,
                            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                        ),
                    )
                }
                if (run != null) {
                    val control = when (run.phase) {
                        RunPhase.RUNNING -> PAUSE to ("Pause" to 1)
                        RunPhase.PAUSED, RunPhase.AUTO_PAUSED -> RESUME to ("Resume" to 2)
                        else -> null
                    }
                    control?.let { (controlAction, meta) ->
                        val (label, requestCode) = meta
                        val controlIntent = Intent(this@RunRecordingService, RunRecordingService::class.java)
                            .setAction(controlAction)
                            .putExtra("owner", intended.permit.owner)
                            .putExtra("id", intended.id)
                            .putExtra("permit", intended.permit.generation)
                            .putExtra("strap", run.strap != null)
                        val pending = PendingIntent.getForegroundService(
                            this@RunRecordingService,
                            requestCode,
                            controlIntent,
                            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                        )
                        val iconRes = if (controlAction == PAUSE) {
                            android.R.drawable.ic_media_pause
                        } else {
                            android.R.drawable.ic_media_play
                        }
                        addAction(
                            Notification.Action.Builder(
                                Icon.createWithResource(this@RunRecordingService, iconRes),
                                label,
                                pending,
                            ).build(),
                        )
                    }
                }
            }
            .build()
    }

    private fun failed(owner: String) {
        errors.value = owner to "Recording stopped. Check location and storage, then reopen your run to resume or finish."
        stopCapture()
    }

    private fun stopCapture() {
        stopInputs()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun stopInputs() {
        worker.removeCallbacks(ticker)
        locations?.let { listener ->
            runCatching { requireNotNull(getSystemService(LocationManager::class.java)).removeUpdates(listener) }
        }
        val sensors = requireNotNull(getSystemService(SensorManager::class.java))
        pressure?.let { sensors.unregisterListener(it) }
        motion?.let { sensors.unregisterListener(it) }
        locations = null
        pressure = null
        motion = null
        motionAccumulator.reset()
        strap?.close()
        strap = null
        engine = null
        capture = null
        lastSavedRun = null
        releaseWakeLock()
        if (instance === this) {
            instance = null
            active.value = null
            liveRun.value = null
            bpm.value = null
            currentPaceSecPerUnit.value = null
        }
    }

    override fun onDestroy() {
        worker.post {
            val activeEngine = engine
            val currentCapture = capture
            if (activeEngine != null &&
                currentCapture != null &&
                ownership.accepts(currentCapture.permit) &&
                activeEngine.run != lastSavedRun &&
                activeEngine.run.phase != RunPhase.FINISHED
            ) {
                runCatching { store.save(activeEngine.run) }
            }
            stopInputs()
            speech?.shutdown()
            tones?.release()
            thread.quitSafely()
        }
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "outdoor-runs"
        private const val NOTIFICATION = 17931
        private const val MOTION_SAMPLING_US = 40_000
        const val OPEN = "com.nmarkspdx.tresfort.OPEN_RUN_RECORDER"
        internal const val RESUME = "resume"
        internal const val PAUSE = "pause"
        internal const val SKIP = "skip"
        internal const val FINISH = "finish"
        internal val active = MutableStateFlow<Pair<String, String>?>(null)
        internal val liveRun = MutableStateFlow<Run?>(null)
        internal val bpm = MutableStateFlow<Int?>(null)
        internal val currentPaceSecPerUnit = MutableStateFlow<Double?>(null)
        internal val errors = MutableStateFlow<Pair<String, String>?>(null)
        @Volatile private var instance: RunRecordingService? = null
        private val ownership = RunOwnership()

        internal fun activateAccount(owner: String) = ownership.activate(owner)
        internal fun permit(owner: String): RunPermit? = ownership.forOwner(owner)
        internal fun checkPermit(permit: RunPermit) = check(ownership.accepts(permit))
        internal fun localWrite(permit: RunPermit, work: () -> Unit) = check(ownership.whileCurrent(permit, work))

        internal fun acceptsNotification(intent: Intent): Boolean {
            if (intent.action != OPEN) return false
            val capture = instance?.capture ?: return false
            return ownership.accepts(capture.permit) && intent.getStringExtra("owner") == capture.permit.owner &&
                intent.getStringExtra("permit") == capture.permit.generation && intent.getStringExtra("id") == capture.id
        }

        internal fun send(context: Context, permit: RunPermit, run: Run, action: String) {
            check(
                run.owner == permit.owner && ownership.whileCurrent(permit) {
                    context.startForegroundService(
                        Intent(context, RunRecordingService::class.java).setAction(action)
                            .putExtra("owner", run.owner).putExtra("id", run.id)
                            .putExtra("permit", permit.generation).putExtra("strap", run.strap != null),
                    )
                },
            )
        }

        fun deleteAccount(context: Context, accountId: String) {
            suspendAccount(context, accountId)
            RunStore.of(context).deleteAccount(accountId)
        }

        fun suspendAccount(@Suppress("UNUSED_PARAMETER") context: Context, accountId: String) {
            val old = ownership.revoke(accountId) ?: return
            val service = instance ?: return
            service.worker.post {
                val e = service.engine ?: return@post
                if (service.capture?.permit != old) return@post
                runCatching {
                    if (e.run.phase == RunPhase.RECOVERY) e.finishRecovery() else e.pause(SystemClock.elapsedRealtime())
                    service.store.save(e.run)
                    service.lastSavedRun = e.run
                }
                service.stopCapture()
            }
        }
    }
}
