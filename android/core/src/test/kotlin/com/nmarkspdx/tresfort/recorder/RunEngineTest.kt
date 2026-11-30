package com.nmarkspdx.tresfort.recorder

import kotlin.test.*
import kotlinx.serialization.json.*
import java.nio.file.Files
import javax.xml.parsers.DocumentBuilderFactory

class RunEngineTest {
    private val start = 1_730_000_000_000L
    private fun fix(t: Long, lat: Double, speed: Double?) = Fix(t,lat,-122.0,30.0,3f,speed)

    @Test fun followsWorkerPrescriptionAndSwiftRepeatOrder() {
        val fixture = Json.parseToJsonElement(requireNotNull(javaClass.getResource("/RecorderPlan.json")).readText()).jsonObject
        val steps = expandedSteps(fixture["steps"])
        assertEquals(fixture.getValue("kinds").jsonArray.map { it.jsonPrimitive.content }, steps.map { it.kind })
        assertEquals(fixture.getValue("rounds").jsonArray.map { it.jsonPrimitive.intOrNull }, steps.map { it.round })
        assertEquals(steps,expandedSteps(JsonPrimitive(fixture.getValue("steps").toString())))
        assertFails { expandedSteps(Json.parseToJsonElement("""[{"repeat":51,"steps":[{"kind":"work","duration_s":1}]}]""")) }
    }

    @Test fun interruptedRunStartsANewTrackAndKeepsTheOriginalId() {
        val r = Run.start("owner", start, emptyList(), false, null)
        val a = RunEngine(r,0)
        a.position(0,fix(0,37.0,2.0)); a.position(1000,fix(1000,37.00002,2.0)); a.pause(1200)
        val saved = Json.decodeFromString<Run>(Json.encodeToString(a.run))
        val b = RunEngine(saved.copy(lastEvent = start + 90_000), 400)
        b.resume(400)
        val first = assertNotNull(b.position(500,fix(500,38.0,2.0)))
        assertEquals(saved.meters, first.meters)
        assertEquals(saved.segment + 1, first.segment)
        assertEquals(saved.id,b.run.id)
        assertEquals(saved.movingMs + 100,b.run.movingMs)
    }

    @Test fun stopAndRecoveryNeverAddMovingTimeOrStaleHeartRate() {
        val e = RunEngine(Run.start("owner",start,emptyList(),false,null),0)
        e.heartRate(900,165); e.finish(1000)
        assertEquals(RunPhase.RECOVERY,e.run.phase)
        e.heartRate(61000,125); e.tick(75000); e.heartRate(121000,109)
        assertEquals(RunPhase.FINISHED,e.run.phase)
        assertEquals(1000L,e.run.movingMs); assertEquals(125,e.run.recovery60); assertEquals(109,e.run.recovery120)
        val stale = RunEngine(Run.start("owner",start,emptyList(),false,null),0)
        stale.heartRate(1,160); stale.finish(11000)
        assertNull(stale.run.recovery0); assertEquals(RunPhase.FINISHED,stale.run.phase)
    }

    @Test fun autoPauseKeepsStandingTimeOutAndRestartsWithoutAJump() {
        val e = RunEngine(Run.start("owner",start,emptyList(),true,null),0)
        for (t in 0..4) e.position(t*1000L,fix(t*1000L,37.0,0.0))
        assertEquals(RunPhase.AUTO_PAUSED,e.run.phase)
        val paused = e.run.movingMs
        e.tick(7000)
        for (n in 0..2) { val t = 8000L + 1000*n; e.position(t,fix(t,37.0+n*0.000015,1.8)) }
        assertEquals(RunPhase.RUNNING,e.run.phase)
        assertEquals(paused,e.run.movingMs); assertEquals(0.0,e.run.meters)
    }

    @Test fun plannedLapsAndManualPauseSurviveTcx() {
        val e = RunEngine(Run.start("owner",start, listOf(Step("work",2,null,null),Step("cooldown",10,null,null)),false,null),0)
        val points = mutableListOf<RunPoint>()
        for(t in 0..3) e.position(t*1000L,fix(t*1000L,37.0+t*0.00002,2.0))?.let(points::add)
        e.pause(3000);e.resume(6000)
        e.position(7000,fix(7000,37.01,2.0))?.let(points::add)
        e.finish(7500)
        assertEquals(listOf("completed","stopped"), e.run.laps.map { it.getValue("end").jsonPrimitive.content })
        assertEquals(4500,e.run.movingMs.toInt())
        val file = Files.createTempFile("recorded-run",".tcx").toFile()
        try {
            writeTcx(file,e.run,points)
            val xml = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
            assertEquals(2,xml.getElementsByTagName("Lap").length)
            assertEquals(3,xml.getElementsByTagName("Track").length)
        } finally { file.delete() }
    }
}
