package com.nmarkspdx.tresfort.plan

import kotlin.test.*
import kotlinx.serialization.json.*

class SlotPrescriptionTest {
    private val draft = SlotDraft("3","8","12","0","90","",false,SlotLoad("50","kg"),"Pause",true)

    @Test fun validBoundsAndWarmupSurviveUnrelatedEdits() {
        val fields = requireNotNull(draft.fields("barbell",false))
        assertEquals(0.0,fields.getValue("target_rpe").jsonPrimitive.double)
        assertEquals(JsonPrimitive(true),fields.getValue("is_warmup"))
        assertNull(draft.copy(reps = "0").fields("barbell",false))
        assertNull(draft.copy(maximum = "7").fields("barbell",false))
        assertNull(draft.copy(rest = "-1").fields("barbell",false))
    }

    @Test fun onlyBodyweightAndTimedAcceptAssistance() {
        val assisted = draft.copy(load = SlotLoad("-10","kg"))
        assertNotNull(assisted.fields("bw",false))
        assertNotNull(assisted.copy(timed = true, duration = "30").fields("timed",false))
        assertNull(assisted.fields("barbell",false))
        assertNull(assisted.fields("cardio",false))
    }

    @Test fun displayUnitChangesKeepPhysicalLoad() {
        val kg = SlotLoad("12.3456789", "kg")
        val pounds = kg.copy(unit="lb")
        assertEquals(kg.value!! / 0.45359237,pounds.value!!)
        assertEquals(kg.raw,pounds.copy(unit="kg").text)
        assertEquals(kg.value,pounds.copy(unit="kg").value)
    }

    @Test fun holdsCardioAndGroupedSlotsKeepTheirWireContracts() {
        val hold = draft.copy(timed=true, duration="45")
        val timed = requireNotNull(hold.fields("timed",true))
        assertEquals(45,timed.getValue("target_reps").jsonPrimitive.int)
        assertEquals(45,timed.getValue("target_duration_s").jsonPrimitive.int)
        assertEquals(JsonNull,timed.getValue("target_reps_max"))
        assertFalse("target_sets" in timed)
        assertFalse("rest_seconds" in timed)
        assertNull(hold.copy(duration="0").fields("timed",false))
        val cardio = requireNotNull(hold.copy(reps="1").fields("cardio",false))
        assertEquals(1,cardio.getValue("target_reps").jsonPrimitive.int)
        assertEquals(45,cardio.getValue("target_duration_s").jsonPrimitive.int)
    }
}
