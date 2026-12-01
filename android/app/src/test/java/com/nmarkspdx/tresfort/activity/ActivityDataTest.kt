package com.nmarkspdx.tresfort.activity

import androidx.health.connect.client.records.ExerciseSessionRecord
import kotlinx.serialization.json.*
import kotlin.test.*

class ActivityDataTest {
    @Test fun historySkipsTombstonesAndPreservesProviderAttribution() {
        val state = Json.parseToJsonElement("""{
            "external_activities":[
                {"id":"a","date":"2026-11-29","source":"health_connect","sport":"ride","deleted_at":null,"canonical":1},
                {"id":"b","date":"2026-11-30","source":"intervals","source_attribution":"Garmin Edge 540"},
                {"id":"c","deleted_at":110},{"id":"d","canonical":0}
            ],
            "activities":[{"id":"e","type":"soccer","date":"2026-11-28"}],
            "sessions":[{"id":"s","status":"completed","workout_id":"w","date":"2026-11-26","started_at":2000,"completed_at":92000},{"id":"p","status":"planned"}],
            "plan":{"workouts":[{"id":"w","name":"Pull day"}]}
        }""").jsonObject
        val rows = history(state)
        assertEquals(listOf("b", "a", "e", "session:s"), rows.map { it.id })
        assertEquals("Pull day", rows.last().title)
        assertEquals(90.0, rows.last().row.number("duration_s"))
        assertEquals(listOf("Garmin Edge 540", "Health Connect", "Entered by hand", "Très Fort workout"), rows.map { it.source })
    }

    @Test fun manualEnduranceWritesCarryStableReceiptAndMetricUnits() {
        val (endpoint, body) = manualRequest("once", "2026-11-20", " Ride ", "20.5", "8.3", "Lunch", 123)
        assertEquals("/api/activities/endurance", endpoint)
        assertEquals("once", body.str("id"))
        assertEquals(1230.0, body.number("duration_s"))
        assertEquals(8300.0, body.number("distance_m"))
        assertNull(body["logged_at"])
        assertTrue(isManualEndurance(" Indoor-Cycling "))
        assertEquals("/api/activities/endurance", manualRequest("alias", "2026-11-20", "jog", "25", "", "", 1).first)
        val (local, soccer) = manualRequest("two", "2026-11-20", "soccer", "42", "", "", 123)
        assertEquals("/api/activities", local)
        assertEquals(42.0, soccer.number("duration_minutes"))
        assertEquals(123.0, soccer.number("logged_at"))
        assertFails { manualRequest("x", "2026-02-31", "walk", "5", "", "", 1) }
        assertFails { manualRequest("x", "2026-02-28", "run", "NaN", "2", "", 1) }
    }

    @Test fun restrictedOriginsAndDevicesAreSkippedByHealthImport() {
        assertFalse(eligibleOrigin("com.whoop.android", "own", null, null))
        assertFalse(eligibleOrigin("com.garmin.android.apps.connectmobile", "own", null, null))
        assertFalse(eligibleOrigin("own", "own", null, null))
        assertFalse(eligibleOrigin("bridge", "own", "Garmin International", "Forerunner"))
        assertFalse(eligibleOrigin("bridge", "own", null, "WHOOP 5.0"))
        assertTrue(eligibleOrigin("watch", "own", "Google", "Pixel Watch"))
    }

    @Test fun legacyGarminRowsUseBoundedDeviceAttribution() {
        fun row(device: String) = ActivityItem(buildJsonObject {
            put("source", "garmin")
            put("raw", buildJsonObject { put("device_name", device) }.toString())
        }, true)
        assertEquals("Garmin Forerunner 945", row("Forerunner 945").source)
        assertEquals("Garmin Edge 540", row("Garmin Edge 540").source)
        assertEquals("Garmin", row("Garmin Edge\nInjected").source)
    }

    @Test fun sportIdentityPreservesCoarseKindForDedup() {
        val soccer = sportForExercise(ExerciseSessionRecord.EXERCISE_TYPE_SOCCER)
        assertEquals("soccer", soccer)
        assertEquals("other", coarseKind(soccer))
        assertEquals("swim", sportForExercise(ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL))
    }

    @Test fun routePreservesPauseAndCrossesDateLineLocally() {
        val data = Json.parseToJsonElement("""{"dlat":[0,0,1000],"dlon":[179999000,-359998000,0],"breaks":[2]}""").jsonObject
        val route = projectedRoute(data)
        assertEquals(listOf(true, false, true), route.map { it.startsLine })
        assertEquals(2000.0, route[1].x, 0.001)
        assertEquals(1000.0, route[2].y)
    }

    @Test fun routeDetailParsesLapsRecoveryHrAndRecordingId() {
        val payload = Json.parseToJsonElement("""{
            "activity_id": "rec-1",
            "recording_id": "11111111-2222-3333-4444-555555555555",
            "route": {"dlat":[0,100],"dlon":[0,100]},
            "heart_rate_recovery": {"at_stop": 168, "after_60s": 134, "after_120s": 116},
            "laps": [
                {"step": 1, "kind": "warmup", "moving_s": 600, "distance_m": 1800, "avg_hr": 138, "max_hr": 149, "end": "completed"},
                {"step": 2, "kind": "work", "round": 1, "rounds": 4, "moving_s": 240, "distance_m": 1000, "avg_hr": 170, "max_hr": 178, "end": "completed"}
            ]
        }""").jsonObject
        val detail = parseRouteDetail(payload)
        assertNotNull(detail.route)
        assertEquals("11111111-2222-3333-4444-555555555555", detail.recordingId)
        assertEquals(34, detail.heartRateRecovery?.drop60s)
        assertEquals(52, detail.heartRateRecovery?.drop120s)
        assertEquals(listOf("Warm-up", "Work (1/4)"), detail.laps.map { it.label })
        assertEquals("4:00 /km", formatPacePerKm(240.0, 1000.0))
    }

    @Test fun powerCadenceAndWhoopRecoveryParseCleanly() {
        val streams = Json.parseToJsonElement("""{
            "power": {
                "avg_w": 212, "max_w": 640, "normalized_w": 228, "work_kj": 765,
                "ftp_w": 260, "intensity": 0.88,
                "best": [{"s": 5, "w": 610}, {"s": 300, "w": 285}, {"s": 1200, "w": 252}],
                "zones": [
                    {"zone": 1, "name": "Recovery", "min_pct": 0, "max_pct": 55, "seconds": 300},
                    {"zone": 2, "name": "Endurance", "min_pct": 55, "max_pct": 76, "seconds": 1800}
                ]
            },
            "cadence": {"avg_rpm": 88, "max_rpm": 112}
        }""").jsonObject
        val power = parsePowerSummary(streams)
        assertNotNull(power)
        assertEquals(228, power.normalizedW)
        assertEquals(listOf("5s", "5m", "20m"), power.best.map { it.lengthLabel })
        assertEquals(2, power.zones.size)
        assertEquals(88, parseCadenceSummary(streams)?.avgRpm)

        val recovery = parseRecoveryDays(Json.parseToJsonElement("""{
            "days": [
                {"date": "2026-11-29", "recovery_score": 64, "hrv_rmssd_ms": 58.2, "resting_hr": 52, "sleep_ms": 27000000, "day_strain": 11.4, "calibrating": false},
                {"date": "2026-11-30", "recovery_score": 82, "hrv_rmssd_ms": 71.5, "resting_hr": 49, "sleep_ms": 28800000, "day_strain": 14.2, "calibrating": false}
            ]
        }""").jsonObject)
        assertEquals(listOf("2026-11-30", "2026-11-29"), recovery.map { it.date })
        assertEquals(82, recovery.first().recoveryScore)
    }

    @Test fun deleteEndpointsMatchDeletableActivitySourcesOnly() {
        val uuid = "11111111-2222-3333-4444-555555555555"
        val manual = ActivityItem(buildJsonObject { put("id", uuid); put("type", "soccer") }, external = false)
        assertEquals("/api/activities/$uuid", deleteEndpointFor(manual))

        val fit = ActivityItem(buildJsonObject {
            put("id", "fit:activity:u1:$uuid"); put("source", "fit"); put("external_id", uuid)
        }, external = true)
        assertEquals("/api/activities/fit/$uuid", deleteEndpointFor(fit))

        val recording = ActivityItem(buildJsonObject {
            put("id", "recording:activity:u1:$uuid"); put("source", "recording"); put("external_id", uuid)
        }, external = true)
        assertEquals("/api/activities/recordings/$uuid", deleteEndpointFor(recording))

        val garmin = ActivityItem(buildJsonObject { put("id", "garmin:1"); put("source", "garmin") }, external = true)
        assertNull(deleteEndpointFor(garmin))

        val session = ActivityItem(buildJsonObject { put("id", "session:$uuid"); put("status", "completed") }, external = false)
        assertNull(deleteEndpointFor(session))
    }

    @Test fun manualRequestAcceptsDecimalCommaInputAndSportCatalogFilters() {
        val (endpoint, body) = manualRequest("id-1", "2026-11-20", "run", "30,5", "5,2", "Tempo", 10L)
        assertEquals("/api/activities/endurance", endpoint)
        assertEquals(1830.0, body.number("duration_s"))
        assertEquals(5200.0, body.number("distance_m"))
        assertTrue(filterSportOptions("pick").any { it.id == "pickleball" })
    }
}
