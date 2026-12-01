package com.nmarkspdx.tresfort

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.os.IBinder
import android.os.Parcel
import android.os.Process
import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.services.storage.TestStorage
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import com.nmarkspdx.tresfort.lifting.*
import java.io.IOException
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class OfflineLiftingJourneyTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test fun logOfflineRecoverInAnotherProcessAndRetryTheSameSet() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        assertEquals("Run android/check.sh emulator for network-isolated tests",
            PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.INTERNET))
        if (Build.VERSION.SDK_INT >= 33) {
            instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        }
        val date = LocalDate.now()
        val account = "smoke-lifting-main"
        val otherAccount = "smoke-lifting-other"
        val plan = Json.parseToJsonElement("""{
            "id":"p","user_id":"$account","version":4,"workouts":[
                {"id":"w","name":"Foundation strength","exercises":[
                    {"id":"slot","exercise_id":"squat","exercise_name":"Goblet squat","order_index":0,
                     "target_sets":3,"target_reps":8,"target_weight":20,"target_weight_unit":"kg"},
                    {"id":"slot2","exercise_id":"rdl","exercise_name":"Romanian deadlift","order_index":1,
                     "target_sets":3,"target_reps":10,"target_weight":40,"target_weight_unit":"kg"}
                ]}
            ]
        }""").jsonObject
        val planned = Json.parseToJsonElement("""{
            "id":"session","date":"$date","slot":0,"user_id":"$account","plan_id":"p","workout_id":"w",
            "kind":"planned","attempt":2,"status":"planned","updated_at":1
        }""").jsonObject
        val priorSet = Json.parseToJsonElement("""{
            "id":"prior-1","user_id":"$account","session_id":"older-session","exercise_id":"squat",
            "reps":8,"weight":18,"weight_unit":"kg","is_warmup":false,"is_timed":false,"logged_at":100,"updated_at":100
        }""").jsonObject
        val observedAt = System.currentTimeMillis()
        val state = buildJsonObject {
            put("plan", plan)
            put("plan_version", 4)
            put("server_time", observedAt)
            put("sessions", JsonArray(listOf(planned)))
            put("sets", JsonArray(listOf(priorSet)))
            for (key in listOf("activities", "external_events", "external_activities")) put(key, JsonArray(emptyList()))
        }
        val storage = SessionStorage(context)
        storage.write("state_$account", TrainingSnapshot.merge(account, null, state).encode())
        storage.write("login", buildJsonObject { put("id", account); put("jwt", "synthetic-offline-session") })
        val scope = LiftScope(account, date.toString(), 0)
        val store = LiftStore(context, scope)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            awaitText("Start")
            compose.onNodeWithText("Start").performClick()
            awaitText("Start workout")
            compose.onNodeWithText("Start workout").performClick()
            awaitText("Set 1 of 3", substring = true)
            compose.onNodeWithText("last time 8 × 18 kg", substring = true).assertExists()
            compose.onNodeWithText("Log set 1").performScrollTo().performClick()
            awaitText("Set 2 of 3", substring = true)
            awaitText("2 pending changes saved on this device")
            capture("synthetic-lifting.png")
            val original = requireNotNull(store.read())
            assertEquals(listOf("start", "log"), original.operations.map { it.action })
            val originalSet = original.operations.last()
            assertEquals(originalSet.id, UUID.fromString(originalSet.body.getValue("id").jsonPrimitive.content).toString())
            assertEquals(8, originalSet.body.getValue("reps").jsonPrimitive.int)
            assertEquals(20.0, originalSet.body.getValue("weight").jsonPrimitive.double, 0.0)
            assertEquals("kg", originalSet.body.getValue("weight_unit").jsonPrimitive.content)
            assertEquals(2, originalSet.body.getValue("expected_attempt").jsonPrimitive.int)

            // Destruction/recreation restores the live UI. A separate process then reads the
            // same journal through the production storage code without any of the UI's caches.
            scenario.recreate()
            awaitText("Set 2 of 3", substring = true)
            compose.onNodeWithText("Set 1 · 8 × 20 kg").performScrollTo().assertExists()
            compose.onNodeWithText("Next: Romanian deadlift · 3 × 10").performScrollTo().assertExists()
            val probe = Intent().setClassName(context, "com.nmarkspdx.tresfort.lifting.LiftCheckpointProbe")
            val bound = CountDownLatch(1)
            var remote: IBinder? = null
            val connection = object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName, service: IBinder) { remote = service; bound.countDown() }
                override fun onServiceDisconnected(name: ComponentName) {}
            }
            assertTrue(context.bindService(probe, connection, Context.BIND_AUTO_CREATE))
            try {
                assertTrue("Cold process failed to bind", bound.await(15, TimeUnit.SECONDS))
                val service = requireNotNull(remote)
                assertEquals(original, readInProbe(service, scope))
                assertNull(readInProbe(service, scope.copy(account = otherAccount)))
                assertNull(readInProbe(service, scope.copy(slot = 1)))
            } finally { context.unbindService(connection) }
            runBlocking {
                retryPendingLifts(context, otherAccount) { _, _, _ -> throw AssertionError("Another member sent this outbox") }
            }

            // Deliver through the real runner. The test transport commits the first set, then
            // drops its acknowledgement. Retry must send byte-for-byte identical JSON and UUID.
            val confirmedSession = JsonObject(planned + buildJsonObject {
                put("status", "in_progress")
                put("updated_at", observedAt + 1)
            })
            val receipts = linkedMapOf<String, JsonObject>()
            val received = mutableListOf<JsonObject>()
            val transport: LiftRequest = { method, path, body ->
                assertEquals("POST", method)
                when (path) {
                    "/api/sessions" -> {
                        assertEquals(original.operations.first().body, body)
                        confirmedSession
                    }
                    "/api/sessions/session/sets" -> {
                        val sent = requireNotNull(body)
                        val id = sent.getValue("id").jsonPrimitive.content
                        received += sent
                        val accepted = receipts.getOrPut(id) {
                            JsonObject(sent + buildJsonObject {
                                put("user_id", account); put("session_id", "session"); put("updated_at", observedAt + 2)
                            })
                        }
                        if (received.size == 1) throw IOException("Synthetic acknowledgement lost")
                        buildJsonObject { put("session", confirmedSession); put("set", accepted); put("deduped", true) }
                    }
                    else -> throw AssertionError("Unexpected request $method $path")
                }
            }
            scenario.onActivity { activity ->
                activity.setContent {
                    TrainingTheme {
                        LiftingScreen(
                            accountId = account,
                            date = date,
                            slot = 0,
                            planId = "p",
                            planVersion = 4,
                            workout = plan.getValue("workouts").jsonArray.single().jsonObject,
                            session = planned,
                            sets = emptyList(),
                            certified = true,
                            request = transport,
                            refresh = {},
                            onBack = {},
                            plan = plan,
                            observedAt = observedAt,
                            allSets = listOf(priorSet),
                        )
                    }
                }
            }
            awaitText("Synthetic acknowledgement lost")
            assertEquals(listOf(originalSet), requireNotNull(store.read()).operations)
            assertTrue(
                "Transmitted set must be rejected atomically by LiftStore.editPendingLog",
                runCatching {
                    store.editPendingLog(original.identity, originalSet.id, buildJsonObject { put("reps", 99) })
                }.isFailure,
            )
            compose.onNodeWithText("Retry sync").performScrollTo().performClick()
            compose.waitUntil(10_000) { store.read()?.operations?.isEmpty() == true }
            compose.runOnIdle {
                assertEquals(listOf(originalSet.body, originalSet.body), received)
                assertEquals(setOf(originalSet.id), receipts.keys)
            }
            val recovered = requireNotNull(store.read())
            assertEquals(original.identity, recovered.identity)
            assertEquals(listOf(originalSet.id), recovered.visibleSets().map { it.getValue("id").jsonPrimitive.content })
            compose.onNodeWithText("Set 2 of 3", substring = true).assertExists()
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

    private fun readInProbe(service: IBinder, scope: LiftScope): LiftJournal? {
        val request = Parcel.obtain()
        val reply = Parcel.obtain()
        try {
            request.writeString(scope.account)
            request.writeString(scope.date)
            request.writeInt(scope.slot)
            assertTrue(service.transact(IBinder.FIRST_CALL_TRANSACTION, request, reply, 0))
            reply.readException()
            assertNotEquals("Checkpoint must be read in a fresh process", Process.myPid(), reply.readInt())
            return reply.readString()?.let { Json.decodeFromString(LiftJournal.serializer(), it) }
        } finally { request.recycle(); reply.recycle() }
    }

    private fun awaitText(text: String, substring: Boolean = false) {
        compose.waitUntil(20_000) {
            compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty()
        }
    }
}
