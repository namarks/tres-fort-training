package com.nmarkspdx.tresfort.plan

import java.math.BigDecimal
import java.math.RoundingMode
import kotlinx.serialization.json.*

/** Keep an unrounded source across unit switches. Typing starts a new source in the selected unit. */
internal data class SlotLoad(val raw: String, val sourceUnit: String, val unit: String = sourceUnit) {
    val value: Double? get() {
        val entered = raw.trim().replace(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null
        return when {
            sourceUnit == unit -> entered
            unit == "kg" -> entered * 0.45359237
            else -> entered / 0.45359237
        }.takeIf { it.isFinite() }
    }
    val text: String get() = if (sourceUnit == unit) raw else value?.let {
        BigDecimal.valueOf(it).setScale(3, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
    } ?: raw
    fun valid(modality: String) = raw.isBlank() || value?.let { it >= 0 || modality in setOf("bw", "timed") } == true
}

internal data class SlotDraft(
    val sets: String, val reps: String, val maximum: String, val rpe: String, val rest: String,
    val duration: String, val timed: Boolean, val load: SlotLoad, val cues: String, val warm: Boolean
) {
    /** Mirrors validateExercisePrescription and the native hold/cardio representation. */
    fun fields(modality: String, grouped: Boolean): JsonObject? {
        val setCount = sets.toIntOrNull()?.takeIf { it > 0 } ?: return null
        val seconds = if (timed) duration.toIntOrNull()?.takeIf { it > 0 } ?: return null else null
        val repCount = if (seconds != null && modality != "cardio") seconds else reps.toIntOrNull()?.takeIf { it > 0 } ?: return null
        val maxReps = if (!timed && maximum.isNotBlank()) maximum.toIntOrNull()?.takeIf { it >= repCount } ?: return null else null
        val effort = if (rpe.isBlank()) null else rpe.replace(',', '.').toDoubleOrNull()?.takeIf { it in 0.0..10.0 } ?: return null
        val restSeconds = rest.toIntOrNull()?.takeIf { it >= 0 } ?: return null
        if (!load.valid(modality) || load.unit !in setOf("lb", "kg")) return null
        return buildJsonObject {
            if (!grouped) { put("target_sets", setCount); put("rest_seconds", restSeconds) }
            put("target_reps", repCount); put("target_reps_max", maxReps); put("target_rpe", effort)
            put("target_weight", load.value); put("target_weight_unit", load.unit); put("target_duration_s", seconds)
            put("cues", cues); put("is_warmup", warm)
        }
    }
}
