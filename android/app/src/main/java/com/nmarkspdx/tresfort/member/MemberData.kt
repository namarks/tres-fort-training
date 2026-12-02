package com.nmarkspdx.tresfort.member

import com.nmarkspdx.tresfort.text
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.serialization.json.*

internal data class ThresholdRow(
    val id: String,
    val sport: String,
    val metric: String,
    val value: Double,
    val effectiveDate: String,
    val source: String,
)

internal data class ThresholdSuggestionRow(
    val sport: String,
    val metric: String,
    val value: Double,
    val asOf: String,
)

internal data class GroupMemberRow(
    val userId: String,
    val effectiveDisplayName: String,
    val perGroupName: String?,
    val isMe: Boolean,
)

internal data class GroupStatRow(
    val userId: String,
    val displayName: String,
    val avatarInitials: String,
    val isMe: Boolean,
    val workoutCount: Int,
    val streakDays: Int,
    val sourceAttribution: String?,
    val streakSourceAttribution: String?,
)

internal fun thresholdMetricsForSport(sport: String): List<String> = when (sport) {
    "ride" -> listOf("ftp_w", "threshold_hr")
    "run" -> listOf("threshold_hr", "threshold_pace_s_per_km")
    else -> emptyList()
}

internal fun thresholdMetricLabel(metric: String): String = when (metric) {
    "ftp_w" -> "FTP (watts)"
    "threshold_hr" -> "Threshold HR (bpm)"
    "threshold_pace_s_per_km" -> "Threshold pace (/km)"
    else -> metric
}

internal fun formatThresholdValue(metric: String, value: Double): String = when (metric) {
    "ftp_w" -> "${value.roundToInt()} W"
    "threshold_hr" -> "${value.roundToInt()} bpm"
    "threshold_pace_s_per_km" -> {
        val sec = value.roundToInt().coerceAtLeast(1)
        String.format(Locale.ROOT, "%d:%02d /km", sec / 60, sec % 60)
    }
    else -> value.toString()
}

/**
 * Validates and parses a member-entered threshold value against the Worker's THRESHOLD_RANGES:
 * - ftp_w: 30..2000
 * - threshold_hr: 60..230
 * - threshold_pace_s_per_km: 120..1200 (accepts `mm:ss` such as `4:15` or raw seconds such as `255`).
 */
internal fun parseThresholdInputValue(metric: String, raw: String): Double? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null
    return when (metric) {
        "ftp_w" -> trimmed.replace(',', '.').toDoubleOrNull()
            ?.takeIf { it.isFinite() && it in 30.0..2000.0 }
        "threshold_hr" -> trimmed.replace(',', '.').toDoubleOrNull()
            ?.takeIf { it.isFinite() && it in 60.0..230.0 }
        "threshold_pace_s_per_km" -> {
            val seconds = if (':' in trimmed) {
                val parts = trimmed.split(':')
                if (parts.size != 2) return null
                val mins = parts[0].toIntOrNull() ?: return null
                val secs = parts[1].toIntOrNull() ?: return null
                if (mins < 0 || secs !in 0..59) return null
                (mins * 60 + secs).toDouble()
            } else {
                trimmed.replace(',', '.').toDoubleOrNull() ?: return null
            }
            seconds.takeIf { it.isFinite() && it in 120.0..1200.0 }
        }
        else -> null
    }
}

internal fun parseThresholds(response: JsonObject?): List<ThresholdRow> {
    val arr = response?.get("thresholds") as? JsonArray ?: return emptyList()
    return arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val id = obj.text("id") ?: return@mapNotNull null
        val sport = obj.text("sport") ?: return@mapNotNull null
        val metric = obj.text("metric") ?: return@mapNotNull null
        val value = (obj["value"] as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
        val date = obj.text("effective_date") ?: return@mapNotNull null
        val source = obj.text("source") ?: "member"
        ThresholdRow(id, sport, metric, value, date, source)
    }.sortedByDescending { it.effectiveDate }
}

internal fun parseThresholdSuggestions(response: JsonObject?): List<ThresholdSuggestionRow> {
    val arr = response?.get("suggestions") as? JsonArray ?: return emptyList()
    return arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val sport = obj.text("sport") ?: return@mapNotNull null
        val metric = obj.text("metric") ?: return@mapNotNull null
        val value = (obj["value"] as? JsonPrimitive)?.doubleOrNull ?: return@mapNotNull null
        val asOf = obj.text("as_of") ?: return@mapNotNull null
        ThresholdSuggestionRow(sport, metric, value, asOf)
    }
}

internal fun parseGroupMembers(groupDetail: JsonObject?, currentUserId: String): List<GroupMemberRow> {
    val arr = groupDetail?.get("members") as? JsonArray ?: return emptyList()
    return arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val uid = obj.text("user_id") ?: return@mapNotNull null
        val effective = obj.text("effective_display_name")?.takeIf { it.isNotBlank() }
            ?: obj.text("display_name")?.takeIf { it.isNotBlank() }
            ?: "Member"
        val override = obj.text("display_name")?.takeIf { it.isNotBlank() }
        GroupMemberRow(
            userId = uid,
            effectiveDisplayName = effective,
            perGroupName = override,
            isMe = uid == currentUserId,
        )
    }
}

/** Mirrors Worker `avatarInitials`: first letter of the first two words, single initial, or `?`. */
internal fun memberInitials(name: String?): String {
    val words = name.orEmpty().trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    return when {
        words.isEmpty() -> "?"
        words.size == 1 -> words[0].substring(0, 1).uppercase(Locale.ROOT)
        else -> (words[0].substring(0, 1) + words[1].substring(0, 1)).uppercase(Locale.ROOT)
    }
}

internal fun parseGroupStats(response: JsonObject?): List<GroupStatRow> {
    val arr = response?.get("members") as? JsonArray ?: return emptyList()
    return arr.mapNotNull { el ->
        val obj = el as? JsonObject ?: return@mapNotNull null
        val uid = obj.text("user_id") ?: return@mapNotNull null
        val name = obj.text("display_name")?.takeIf { it.isNotBlank() } ?: "Member"
        val initials = obj.text("avatar_initials")?.takeIf { it.isNotBlank() } ?: memberInitials(name)
        val isMe = (obj["is_me"] as? JsonPrimitive)?.booleanOrNull == true
        val count = (obj["workout_count"] as? JsonPrimitive)?.intOrNull ?: 0
        val streak = (obj["streak_days"] as? JsonPrimitive)?.intOrNull ?: 0
        val attr = obj.text("source_attribution")
        val streakAttr = obj.text("streak_source_attribution")
        GroupStatRow(uid, name, initials, isMe, count, streak, attr, streakAttr)
    }.sortedWith(compareByDescending<GroupStatRow> { it.workoutCount }.thenByDescending { it.streakDays }.thenBy { it.displayName })
}
