package com.nmarkspdx.tresfort.member

import kotlin.test.*
import kotlinx.serialization.json.*

class MemberDataTest {
    @Test fun thresholdParsingAndFormattingRespectWorkerBounds() {
        assertEquals(260.0, parseThresholdInputValue("ftp_w", "260"))
        assertNull(parseThresholdInputValue("ftp_w", "10"))
        assertNull(parseThresholdInputValue("ftp_w", "2500"))

        assertEquals(172.0, parseThresholdInputValue("threshold_hr", "172"))
        assertNull(parseThresholdInputValue("threshold_hr", "45"))

        assertEquals(255.0, parseThresholdInputValue("threshold_pace_s_per_km", "4:15"))
        assertEquals(255.0, parseThresholdInputValue("threshold_pace_s_per_km", "255"))
        assertNull(parseThresholdInputValue("threshold_pace_s_per_km", "4:75"))
        assertNull(parseThresholdInputValue("threshold_pace_s_per_km", "1:30"))

        assertEquals("260 W", formatThresholdValue("ftp_w", 260.0))
        assertEquals("172 bpm", formatThresholdValue("threshold_hr", 172.0))
        assertEquals("4:15 /km", formatThresholdValue("threshold_pace_s_per_km", 255.0))
    }

    @Test fun thresholdResponsesSuggestionsMembersAndStatsParseCleanly() {
        val thresholds = parseThresholds(Json.parseToJsonElement("""{
            "thresholds": [
                {"id":"t1","sport":"ride","metric":"ftp_w","value":255,"effective_date":"2026-10-01","source":"member"},
                {"id":"t2","sport":"run","metric":"threshold_pace_s_per_km","value":260,"effective_date":"2026-11-15","source":"intervals"}
            ]
        }""").jsonObject)
        assertEquals(listOf("t2", "t1"), thresholds.map { it.id })

        val suggestions = parseThresholdSuggestions(Json.parseToJsonElement("""{
            "suggestions": [{"sport":"ride","metric":"ftp_w","value":268,"as_of":"2026-11-28"}]
        }""").jsonObject)
        assertEquals(1, suggestions.size)
        assertEquals("2026-11-28", suggestions.first().asOf)

        val members = parseGroupMembers(Json.parseToJsonElement("""{
            "id":"g1","name":"Crew",
            "members":[
                {"user_id":"u1","display_name":"Nick M","effective_display_name":"Nick M"},
                {"user_id":"u2","display_name":null,"effective_display_name":"Alex"}
            ]
        }""").jsonObject, "u1")
        assertEquals(2, members.size)
        assertTrue(members.first().isMe)
        assertFalse(members.last().isMe)

        val stats = parseGroupStats(Json.parseToJsonElement("""{
            "members":[
                {"user_id":"u2","display_name":"Alex","avatar_initials":"AL","is_me":false,"workout_count":3,"streak_days":2},
                {"user_id":"u1","display_name":"Nick","avatar_initials":"NI","is_me":true,"workout_count":5,"streak_days":4,"source_attribution":"Includes Garmin"}
            ]
        }""").jsonObject)
        assertEquals(listOf("u1", "u2"), stats.map { it.userId })
        assertEquals("Includes Garmin", stats.first().sourceAttribution)
    }

    @Test fun memberInitialsMatchesWorkerRule() {
        assertEquals("NM", memberInitials("Nick Marks"))
        assertEquals("NA", memberInitials("Nick Alan Marks"))
        assertEquals("D", memberInitials("Dad"))
        assertEquals("?", memberInitials("   "))
        assertEquals("?", memberInitials(null))
    }
}
