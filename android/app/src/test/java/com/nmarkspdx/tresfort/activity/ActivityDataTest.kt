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
}
