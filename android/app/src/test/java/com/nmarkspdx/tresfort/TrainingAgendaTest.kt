package com.nmarkspdx.tresfort

import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.LocalDate
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class TrainingAgendaTest {
    @Test fun manualActivityAloneMarksAPastDateAndAppearsInItsAgenda() {
        val yesterday = LocalDate.parse("2026-11-29")
        val today = yesterday.plusDays(1)
        val state = Json.parseToJsonElement("""{
            "server_time": 11, "plan_version": 0, "plan": null,
            "sessions": [], "sets": [], "external_events": [], "external_activities": [],
            "activities": [{"id":"match","user_id":"member","date":"2026-11-29","updated_at":10,
                            "type":"soccer","title":"Evening match"}]
        }""").jsonObject
        val snapshot = TrainingSnapshot.merge("member", null, state)
        val projection = snapshot.calendar(yesterday, yesterday, today).singleOrNull()
        assertNull(projection)
        val agenda = TrainingAgenda(snapshot, today)
        assertTrue(agenda.hasTraining(yesterday, projection))
        assertEquals("Logged activity", agenda.dateLabel(yesterday, projection))
        assertEquals(listOf("Evening match"), agenda.entries(yesterday, projection).map { it.title })
        assertFalse(agenda.hasTraining(yesterday.minusDays(1), null))
        assertTrue(agenda.entries(yesterday.minusDays(1), null).isEmpty())
    }
}
