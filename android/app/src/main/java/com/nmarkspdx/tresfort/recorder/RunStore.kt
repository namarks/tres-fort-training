package com.nmarkspdx.tresfort.recorder

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.util.Locale
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.*

/** App-private, append-only samples. A point and the runner state that counted its distance
 * commit together. All access is scoped to an account, including reads after a restart. */
internal class RunStore private constructor(context: Context) :
    SQLiteOpenHelper(context, "recorded-runs.db", null, 1) {
    val revision = MutableStateFlow(0L)
    override fun onConfigure(db: SQLiteDatabase) { db.setForeignKeyConstraintsEnabled(true) }
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE runs(id TEXT PRIMARY KEY, owner TEXT NOT NULL, start INTEGER NOT NULL, finished INTEGER NOT NULL, body TEXT NOT NULL)")
        db.execSQL("CREATE UNIQUE INDEX active_recording ON runs(owner) WHERE finished = 0")
        db.execSQL("CREATE TABLE points(id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, time INTEGER NOT NULL, segment INTEGER NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL, altitude REAL, hr INTEGER, meters REAL NOT NULL, PRIMARY KEY(id,time))")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) { error("Unknown run schema") }

    private fun values(run: Run) = ContentValues().apply {
        put("id", run.id); put("owner", run.owner); put("start", run.start)
        put("finished", if (run.phase == RunPhase.FINISHED) 1 else 0)
        put("body", Json.encodeToString(run))
    }
    @Synchronized fun create(run: Run) {
        writableDatabase.insertOrThrow("runs", null, values(run))
        revision.value++
    }
    @Synchronized fun list(owner: String): List<Run> =
        readableDatabase.rawQuery("SELECT body FROM runs WHERE owner=? ORDER BY start DESC", arrayOf(owner)).use { c ->
            buildList { while (c.moveToNext()) add(Json.decodeFromString<Run>(c.getString(0))) }
        }
    @Synchronized fun get(owner: String, id: String): Run? =
        readableDatabase.rawQuery("SELECT body FROM runs WHERE owner=? AND id=?", arrayOf(owner, id)).use { c ->
            if (c.moveToFirst()) Json.decodeFromString<Run>(c.getString(0)) else null
        }
    @Synchronized fun save(run: Run, point: RunPoint? = null) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            check(db.update("runs", values(run), "owner=? AND id=? AND finished=0", arrayOf(run.owner, run.id)) == 1) { "Run is no longer active" }
            if (point != null) db.insertOrThrow("points", null, ContentValues().apply {
                put("id", run.id); put("time", point.time); put("segment", point.segment)
                put("latitude", point.lat); put("longitude", point.lon); put("altitude", point.altitude)
                put("hr", point.hr); put("meters", point.meters)
            })
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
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
        writableDatabase.delete("runs", "owner=? AND id=? AND finished=1", arrayOf(owner, id)); revision.value++
    }
    @Synchronized fun deleteAccount(owner: String) {
        writableDatabase.delete("runs", "owner=?", arrayOf(owner)); revision.value++
    }
    @Synchronized fun points(owner: String, id: String): List<RunPoint> =
        readableDatabase.rawQuery("""
            SELECT p.time,p.segment,p.latitude,p.longitude,p.altitude,p.hr,p.meters FROM points p
            JOIN runs r ON r.id=p.id WHERE r.owner=? AND r.id=? ORDER BY p.time
        """.trimIndent(), arrayOf(owner,id)).use { c ->
            buildList { while (c.moveToNext()) add(RunPoint(c.getLong(0),c.getInt(1),c.getDouble(2),c.getDouble(3),
                if (c.isNull(4)) null else c.getDouble(4), if (c.isNull(5)) null else c.getInt(5),c.getDouble(6))) }
        }
    companion object {
        @Volatile private var instance: RunStore? = null
        fun of(context: Context): RunStore = instance ?: synchronized(this) {
            instance ?: RunStore(context.applicationContext).also { instance = it }
        }
    }
}

internal fun Run.uploadFields(): Map<String,String> = buildMap {
    put("id", id); put("date", date); put("name", "Outdoor run")
    recovery0?.let { put("recovery_hr_at_stop", it.toString()) }
    recovery60?.let { put("recovery_hr_after_60s", it.toString()) }
    recovery120?.let { put("recovery_hr_after_120s", it.toString()) }
    climb?.let { put("elevation_gain_m", "%.1f".format(Locale.US, it.coerceAtMost(10000.0))) }
    if (laps.isNotEmpty()) put("laps", JsonArray(laps).toString())
}

