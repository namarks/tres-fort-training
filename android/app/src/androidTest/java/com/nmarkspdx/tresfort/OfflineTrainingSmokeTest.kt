package com.nmarkspdx.tresfort

import android.Manifest
import android.content.pm.PackageManager
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.LocalDate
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
        val state = Json.parseToJsonElement("""{
            "plan":{"id":"p","user_id":"$account","version":1,"workouts":[
                {"id":"w","name":"Foundation strength","exercises":[
                    {"id":"slot","exercise_id":"squat","exercise_name":"Goblet squat","target_sets":3,"target_reps":8}
                ]}
            ]},
            "plan_version":1,"server_time":${System.currentTimeMillis()},"sets":[],"sessions":[
                {"id":"session","user_id":"$account","date":"$today","status":"planned","slot":0,"workout_id":"w","updated_at":1}
            ],"activities":[],"external_events":[],"external_activities":[]
        }""").jsonObject
        val storage = SessionStorage(context)
        storage.write("state_" + account, TrainingSnapshot.merge(account, null, state).encode())
        storage.write("login", buildJsonObject { put("id", account); put("jwt", "synthetic-offline-session") })

        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            awaitText("Foundation strength")
            awaitText("Showing saved training. Refresh to check for changes.")
            compose.onNodeWithText("Up next").assertIsDisplayed()
            compose.onNode(hasText("Calendar") and hasClickAction()).performClick()
            compose.onNodeWithContentDescription("Next month").assertIsDisplayed()
            compose.onNodeWithText("Foundation strength").performScrollTo().performClick()
            compose.onNodeWithText("Goblet squat").assertIsDisplayed()
            compose.onNodeWithText("3 sets · 8 reps").assertIsDisplayed()
            scenario.recreate()
            compose.onNode(hasText("Today") and hasClickAction()).performClick()
            awaitText("Foundation strength")
            compose.onNodeWithTag("googleSignIn").assertDoesNotExist()
        }
    }

    private fun awaitText(text: String) {
        compose.waitUntil(timeoutMillis = 20_000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }
    }
}
