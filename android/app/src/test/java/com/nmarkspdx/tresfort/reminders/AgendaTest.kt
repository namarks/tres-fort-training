package com.nmarkspdx.tresfort.reminders

import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.*
import kotlin.test.*
import kotlinx.serialization.json.*

class AgendaTest {
    private val today = LocalDate.of(2026, 11, 30)
    private val now = today.atStartOfDay(ZoneId.of("America/Los_Angeles"))
    private val preferences = ReminderTimes(scheduled = true, evening = true)
    private fun snapshot(sessions: String = "[]", activities: String = "[]", external: String = "[]"): TrainingSnapshot {
        val state = Json.parseToJsonElement("""{
            "plan":{"id":"plan","user_id":"member","version":1,
                "workouts":[{"id":"a","name":"Strength","exercises":[{"id":"squat"}]},
                           {"id":"b","name":"Easy run","exercises":[]}],
                "schedule":{"week":{"mon":"a","tue":"a"},"extras":{"mon":["b"]},
                            "times":{"mon":{"a":"09:30"}}}},
            "plan_version":1,"server_time":${now.toInstant().toEpochMilli()},
            "sessions":$sessions,"activities":$activities,"sets":[],"external_events":[],"external_activities":$external
        }""").jsonObject
        return TrainingSnapshot.merge("member", null, state)
    }

    private fun localAlerts(data: Agenda) = data.alerts.map { Instant.ofEpochMilli(it).atZone(now.zone) }
        .filter { it.toLocalDate() == today }.map { it.toLocalTime() }

    @Test fun scheduledTimesUseLocalCivilDatesAndPendingExtrasUseEvening() {
        val data = agenda(snapshot(), now, preferences)
        assertEquals("Strength", data.summary)
        assertEquals(listOf(LocalTime.of(9, 30), LocalTime.of(18, 0)), localAlerts(data))
        val tuesday = agenda(snapshot(), now.plusDays(1), preferences)
        assertContains(tuesday.alerts, now.plusDays(1).withHour(7).toInstant().toEpochMilli())
        assertTrue(agenda(snapshot(), now, ReminderTimes()).alerts.isEmpty())
    }

    @Test fun completedSlotAndLoggedRunSuppressTheirRespectiveAlerts() {
        val sessions = """[{"id":"s","user_id":"member","updated_at":1,"slot":0,"date":"$today","status":"completed","workout_id":"a"}]"""
        val activities = """[{"id":"r","user_id":"member","updated_at":1,"date":"$today","type":"run"}]"""
        val data = agenda(snapshot(sessions, activities), now, preferences)
        assertEquals("Workout complete", data.summary)
        assertTrue(localAlerts(data).isEmpty())
    }

    @Test fun privateProviderCompletionsDoNotChangeWidgetOrReminderBehavior() {
        val external = """[{"id":"r","user_id":"member","synced_at":1,"date":"$today","kind":"run","source":"garmin","name":"Private run"}]"""
        assertEquals(agenda(snapshot(), now, preferences), agenda(snapshot(external = external), now, preferences))
    }

    @Test fun oldSnapshotsAndSignedOutStateDoNotAdvertisePlans() {
        val stale = agenda(snapshot(), now.plusWeeks(2), preferences)
        assertEquals("Open Très Fort to refresh", stale.summary)
        assertTrue(stale.alerts.isEmpty())
        assertEquals(Agenda("Open Très Fort", emptyList()), agenda(null, now, preferences))
    }
}
