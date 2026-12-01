package com.nmarkspdx.tresfort

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.services.storage.TestStorage
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class OfflineTrainingSmokeTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Test
    fun cachedMemberCanReviewTodayAndCalendarWithoutAConnection() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("Use ./check.sh emulator for the network-isolated smoke build",
            PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.INTERNET))

        val account = "offline-smoke"
        val today = LocalDate.now()
        val monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        val tomorrow = today.plusDays(1)
        val todayKey = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")[today.dayOfWeek.value - 1]
        val tomorrowKey = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")[tomorrow.dayOfWeek.value - 1]
        val state = Json.parseToJsonElement("""{
            "plan":{
                "id":"p","user_id":"$account","version":1,
                "schedule":{
                    "week":{"$todayKey":"w","$tomorrowKey":"run"},
                    "extras":{"$todayKey":["core"]},
                    "times":{"$todayKey":{"w":"18:00","core":"20:00"}}
                },
                "workouts":[
                    {"id":"w","name":"Foundation strength","exercises":[
                        {"id":"slot","exercise_id":"squat","exercise_name":"Goblet squat","target_sets":3,"target_reps":8,"target_weight":53,"target_weight_unit":"lb"}
                    ]},
                    {"id":"core","name":"Core","exercises":[]},
                    {"id":"run","name":"Easy run","exercises":[
                        {"id":"run_slot","exercise_id":"ex_outdoor_run","exercise_name":"Outdoor run","target_sets":1,"target_reps":1,"target_duration_s":1800}
                    ]}
                ]
            },
            "plan_version":1,"server_time":${System.currentTimeMillis()},"sets":[],
            "sessions":[
                {"id":"session","user_id":"$account","date":"$today","status":"planned","slot":0,"workout_id":"w","updated_at":1}
            ],
            "activities":[
                {"id":"done-monday","user_id":"$account","date":"$monday","type":"walk","title":"Morning walk","duration_minutes":30,"updated_at":1}
            ],
            "external_events":[],
            "external_activities":[
                {"id":"garmin-run","user_id":"$account","source":"garmin","source_attribution":"Garmin Forerunner 965","date":"$monday","sport":"run","name":"Tempo run","moving_time_sec":2520,"distance_m":7200,"average_hr":158,"canonical":1,"synced_at":1},
                {"id":"whoop-ride","user_id":"$account","source":"whoop","date":"$monday","sport":"ride","name":"Recovery spin","moving_time_sec":1800,"average_hr":126,"strain":8.4,"canonical":1,"synced_at":1}
            ]
        }""").jsonObject
        val storage = SessionStorage(context)
        storage.write("state_" + account, TrainingSnapshot.merge(account, null, state).encode())
        storage.write("login", buildJsonObject { put("id", account); put("jwt", "synthetic-offline-session") })

        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            awaitText("Foundation strength")
            awaitText("Showing saved training. Refresh to check for changes.")
            compose.onNodeWithText("UP NEXT", substring = true).assertIsDisplayed()
            compose.onNodeWithText("Start").assertIsDisplayed()
            compose.onAllNodesWithText("Core").onFirst().assertIsDisplayed()
            compose.onNodeWithText("Log").assertIsDisplayed()
            compose.onNodeWithText("THIS WEEK").assertExists()
            compose.onNodeWithText("COMING UP").assertExists()
            compose.onNode(hasText("Group") and hasClickAction()).assertIsDisplayed()
            capture("synthetic-today.png")

            // Open Calendar via the Look C Calendar › link under Coming up
            compose.onNodeWithText("Calendar").performScrollTo().performClick()
            compose.onNodeWithContentDescription("Next month").assertIsDisplayed()
            capture("synthetic-calendar.png")

            // Open workout details bottom sheet from Calendar
            compose.onNodeWithText("Foundation strength").performScrollTo().performClick()
            compose.onNodeWithText("Goblet squat").assertIsDisplayed()
            compose.onNodeWithText("3 sets · 8 reps · 53 lb").assertIsDisplayed()
            compose.onNodeWithText("Close").performClick()

            // Return to Today across Activity recreation
            scenario.recreate()
            compose.onNodeWithContentDescription("Back").performClick()
            awaitText("Foundation strength")
            compose.onNodeWithTag("googleSignIn").assertDoesNotExist()

            // Verify Look C Activity tab, Garmin attribution, WHOOP strain wording, and native manual-log pickers
            compose.onNode(hasText("Activity") and hasClickAction()).performClick()
            awaitText("Tempo run")
            compose.onNodeWithText("Garmin Forerunner 965").assertIsDisplayed()
            compose.onNodeWithText("Recovery spin").assertIsDisplayed()
            compose.onNodeWithText("Strain 8.4", substring = true).assertIsDisplayed()
            capture("synthetic-activity.png")

            compose.onNodeWithText("Log activity").performClick()
            awaitText("LOG ACTIVITY")
            compose.onNodeWithText("All sports…").assertIsDisplayed()
            compose.onNodeWithText("Change").assertIsDisplayed()
            compose.onNodeWithText("Date (YYYY-MM-DD)").assertDoesNotExist()
            compose.onNodeWithContentDescription("Back").performClick()
            awaitText("Tempo run")

            // Verify Look C Plan tab: native date pickers, reminder times, Workouts editor & Block view
            compose.onNode(hasText("Plan") and hasClickAction()).performClick()
            awaitText("CHANGE A DATE")
            compose.onNodeWithText("Date (YYYY-MM-DD)").assertDoesNotExist()
            compose.onNodeWithText("Move to date (YYYY-MM-DD)").assertDoesNotExist()
            compose.onNodeWithText("REPEATING WEEK & REMINDER TIMES").assertExists()
            capture("synthetic-plan.png")

            compose.onNodeWithText("Workouts").performClick()
            awaitText("New workout")
            compose.onNodeWithText("Foundation strength").performClick()
            awaitText("WORKOUT DETAILS")
            compose.onNodeWithText("Delete workout").assertExists()
            compose.onNodeWithContentDescription("Back").performClick()

            compose.onNodeWithText("Block").performClick()
            awaitText("GOAL EVENT")
            compose.onNodeWithText("Build a training block").assertExists()

            // Verify Look C Group tab and Account/Profile/Thresholds screen offline
            compose.onNode(hasText("Group") and hasClickAction()).performClick()
            awaitText("PRIVATE GROUPS")
            compose.onNodeWithText("CREATE OR JOIN").assertExists()
            compose.onNodeWithText("SAFETY").assertExists()
            capture("synthetic-group.png")

            compose.onNodeWithContentDescription("Account").performClick()
            awaitText("PROFILE")
            compose.onNodeWithText("ATHLETE THRESHOLDS").assertExists()
            compose.onNodeWithText("+ Add").assertExists()
            capture("synthetic-account.png")
        }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val store = TestStorage(instrumentation.targetContext.contentResolver)
        val bitmap = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
        try {
            store.openOutputFile(name).use { output ->
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output))
            }
        } finally {
            bitmap.recycle()
        }
    }

    private fun awaitText(text: String) {
        compose.waitUntil(timeoutMillis = 20_000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }
    }
}
