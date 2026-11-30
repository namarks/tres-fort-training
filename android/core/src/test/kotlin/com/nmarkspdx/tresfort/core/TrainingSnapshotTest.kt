package com.nmarkspdx.tresfort.core

import kotlinx.serialization.json.*
import kotlin.test.*

class TrainingSnapshotTest {
    private val account = "member"
    private fun obj(raw: String) = Json.parseToJsonElement(raw).jsonObject
    private val full = obj("""{
        "plan":{"id":"plan","user_id":"member","version":1,"workouts":[]},
        "plan_version":1,"server_time":101,"external_sync_cursors_version":2,
        "sessions":[],"sets":[{"id":"set","user_id":"member","updated_at":100,"reps":5}],
        "external_events":[],"external_activities":[],"activities":[]
    }""")
    private fun pull(changes: String): JsonObject = JsonObject(full + obj(changes))

    @Test fun deltaPreservesPlanAndRemovesTombstonesAcrossRestart() {
        val first = TrainingSnapshot.merge(account, null, full)
        val cached = assertNotNull(TrainingSnapshot.restore(account, first.encode()))
        assertEquals("?since=1&sets_since=100&events_since=100&activities_since=100&log_since=100", cached.syncQuery())
        val delta = pull("""{"plan":null,"server_time":103,"sets":[
            {"id":"set","user_id":"member","updated_at":102,"deleted_at":102}
        ],"sessions":[{"id":"session","user_id":"member","updated_at":102,"slot":2}]}""")
        val next = TrainingSnapshot.merge(account, cached, delta)
        assertEquals(first.plan, next.plan)
        assertTrue(next.state.rows("sets").isEmpty())
        val repeated = TrainingSnapshot.merge(account, next, delta)
        assertEquals(next.encode(), repeated.encode())
        assertEquals(2L, repeated.state.rows("sessions").single().long("slot"))
    }

    @Test fun staleRowsCannotReplaceNewerValuesAndInvalidResponsesCannotAdvanceCursors() {
        val first = TrainingSnapshot.merge(account, null, full)
        val older = pull("""{"plan":null,"server_time":110,"sets":[
            {"id":"set","user_id":"member","updated_at":99,"reps":3}
        ]}""")
        assertEquals(5L, TrainingSnapshot.merge(account, first, older).state.rows("sets").single().long("reps"))
        assertFails { TrainingSnapshot.merge(account, first, pull("""{"server_time":90}""")) }
        assertFails { TrainingSnapshot.merge(account, first, pull("""{"plan_version":2,"plan":null}""")) }
        assertFails { TrainingSnapshot.merge(account, null, JsonObject(full - "sessions")) }
        assertEquals(first.encode(), TrainingSnapshot.restore(account, first.encode())?.encode())
    }

    @Test fun accountSwitchRejectsCacheAndUnrelatedRows() {
        val first = TrainingSnapshot.merge(account, null, full)
        assertNull(TrainingSnapshot.restore("other", first.encode()))
        assertFails { TrainingSnapshot.merge("other", first, full) }
        assertFails { TrainingSnapshot.merge(account, first,
            pull("""{"sets":[{"id":"set","user_id":"other","updated_at":105}]}""")) }
        assertNull(TrainingSnapshot.restore(account, JsonObject(first.encode() + ("format" to JsonPrimitive(99)))))
    }

    @Test fun fullReplacementHandlesPlanRemovalAndLegacyExternalFeeds() {
        val first = TrainingSnapshot.merge(account, null,
            pull("""{"external_sync_cursors_version":1,"external_events":[{"id":"gone","user_id":"member","synced_at":100}]}"""))
        assertContains(first.syncQuery(), "events_since=0&activities_since=0")
        val second = TrainingSnapshot.merge(account, first, pull("""{"plan":null,"plan_version":0}"""))
        assertNull(second.plan)
        assertTrue(second.state.rows("external_events").isEmpty())
    }
}
