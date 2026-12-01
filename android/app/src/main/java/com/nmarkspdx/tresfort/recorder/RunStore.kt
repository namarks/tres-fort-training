package com.nmarkspdx.tresfort.recorder

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.nmarkspdx.tresfort.SessionStorage
import java.util.Locale
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
private data class SealedRunPoint(
    val segment: Int,
    val lat: Double,
    val lon: Double,
    val altitude: Double?,
    val hr: Int?,
    val meters: Double,
)

/**
 * App-private, append-only samples. A point and the runner state that counted its distance
 * commit together. Run metadata and GPS points are encrypted at rest via AndroidKeyStore
 * AES-GCM bound to account + run ID AAD; legacy v1 plaintext rows remain readable on upgrade.
 */
internal class RunStore private constructor(context: Context) :
    SQLiteOpenHelper(context, "recorded-runs.db", null, 2) {
    private val storage = SessionStorage(context.applicationContext)
    val revision = MutableStateFlow(0L)

    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE runs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, start INTEGER NOT NULL, finished INTEGER NOT NULL, body TEXT NOT NULL)")
        db.execSQL("CREATE UNIQUE INDEX active_recording ON runs(owner) WHERE finished = 0")
        db.execSQL("CREATE TABLE points_enc(id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, time INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(id,time))")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("CREATE TABLE IF NOT EXISTS points_enc(id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, time INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(id,time))")
        }
    }

    private fun bodyAad(owner: String, id: String) = "run_body:$owner:$id"
    private fun pointAad(owner: String, id: String, time: Long) = "run_point:$owner:$id:$time"

    private fun values(run: Run) = ContentValues().apply {
        put("id", run.id)
        put("owner", run.owner)
        put("start", run.start)
        put("finished", if (run.phase == RunPhase.FINISHED) 1 else 0)
        put("body", storage.sealText(bodyAad(run.owner, run.id), Json.encodeToString(run)))
    }

    private fun decodeRun(owner: String, id: String, storedBody: String): Run =
        Json.decodeFromString<Run>(storage.openText(bodyAad(owner, id), storedBody))

    @Synchronized fun create(run: Run) {
        writableDatabase.insertOrThrow("runs", null, values(run))
        revision.value++
    }

    @Synchronized fun list(owner: String): List<Run> =
        readableDatabase.rawQuery("SELECT id, body FROM runs WHERE owner=? ORDER BY start DESC", arrayOf(owner)).use { c ->
            buildList {
                while (c.moveToNext()) add(decodeRun(owner, c.getString(0), c.getString(1)))
            }
        }

    @Synchronized fun get(owner: String, id: String): Run? =
        readableDatabase.rawQuery("SELECT body FROM runs WHERE owner=? AND id=?", arrayOf(owner, id)).use { c ->
            if (c.moveToFirst()) decodeRun(owner, id, c.getString(0)) else null
        }

    @Synchronized fun save(run: Run, point: RunPoint? = null) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            check(db.update("runs", values(run), "owner=? AND id=? AND finished=0", arrayOf(run.owner, run.id)) == 1) {
                "Run is no longer active"
            }
            if (point != null) {
                val rawPoint = Json.encodeToString(
                    SealedRunPoint(point.segment, point.lat, point.lon, point.altitude, point.hr, point.meters),
                )
                val sealed = storage.sealText(pointAad(run.owner, run.id, point.time), rawPoint)
                db.insertOrThrow("points_enc", null, ContentValues().apply {
                    put("id", run.id)
                    put("time", point.time)
                    put("payload", sealed)
                })
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        revision.value++
    }

    @Synchronized fun mark(owner: String, id: String, health: Boolean) {
        val run = get(owner, id) ?: return
        check(run.phase == RunPhase.FINISHED)
        val new = if (health) run.copy(healthExported = true) else run.copy(uploaded = true)
        writableDatabase.update("runs", values(new), "owner=? AND id=?", arrayOf(owner, id))
        revision.value++
    }

    @Synchronized fun delete(owner: String, id: String) {
        writableDatabase.delete("runs", "owner=? AND id=? AND finished=1", arrayOf(owner, id))
        revision.value++
    }

    @Synchronized fun deleteAccount(owner: String) {
        writableDatabase.delete("runs", "owner=?", arrayOf(owner))
        revision.value++
    }

    private fun hasLegacyPointsTable(db: SQLiteDatabase): Boolean =
        db.rawQuery("SELECT 1 FROM sqlite_master WHERE type='table' AND name='points'", null).use { it.moveToFirst() }

    @Synchronized fun points(owner: String, id: String): List<RunPoint> {
        val db = readableDatabase
        val collected = linkedMapOf<Long, RunPoint>()
        if (hasLegacyPointsTable(db)) {
            db.rawQuery(
                """
                SELECT p.time,p.segment,p.latitude,p.longitude,p.altitude,p.hr,p.meters FROM points p
                JOIN runs r ON r.id=p.id WHERE r.owner=? AND r.id=? ORDER BY p.time
                """.trimIndent(),
                arrayOf(owner, id),
            ).use { c ->
                while (c.moveToNext()) {
                    val t = c.getLong(0)
                    collected[t] = RunPoint(
                        time = t,
                        segment = c.getInt(1),
                        lat = c.getDouble(2),
                        lon = c.getDouble(3),
                        altitude = if (c.isNull(4)) null else c.getDouble(4),
                        hr = if (c.isNull(5)) null else c.getInt(5),
                        meters = c.getDouble(6),
                    )
                }
            }
        }
        db.rawQuery(
            """
            SELECT p.time,p.payload FROM points_enc p
            JOIN runs r ON r.id=p.id WHERE r.owner=? AND r.id=? ORDER BY p.time
            """.trimIndent(),
            arrayOf(owner, id),
        ).use { c ->
            while (c.moveToNext()) {
                val t = c.getLong(0)
                val decoded = Json.decodeFromString<SealedRunPoint>(storage.openText(pointAad(owner, id, t), c.getString(1)))
                collected[t] = RunPoint(t, decoded.segment, decoded.lat, decoded.lon, decoded.altitude, decoded.hr, decoded.meters)
            }
        }
        return collected.values.sortedBy { it.time }
    }

    companion object {
        @Volatile private var instance: RunStore? = null
        fun of(context: Context): RunStore = instance ?: synchronized(this) {
            instance ?: RunStore(context.applicationContext).also { instance = it }
        }
    }
}

internal fun Run.uploadFields(): Map<String, String> = buildMap {
    put("id", id)
    put("date", date)
    put("name", "Outdoor run")
    recovery0?.let { put("recovery_hr_at_stop", it.toString()) }
    recovery60?.let { put("recovery_hr_after_60s", it.toString()) }
    recovery120?.let { put("recovery_hr_after_120s", it.toString()) }
    climb?.let { put("elevation_gain_m", "%.1f".format(Locale.US, it.coerceAtMost(10000.0))) }
    if (laps.isNotEmpty()) put("laps", JsonArray(laps).toString())
}
