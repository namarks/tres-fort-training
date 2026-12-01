package com.nmarkspdx.tresfort.lifting

import java.io.File
import java.util.Locale
import kotlin.test.*
import kotlinx.serialization.json.*

class LiftJournalTest {
    private val scope = LiftScope("member", "2026-09-08", 0)
    private val example: JsonObject by lazy {
        val fixtures = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "ios/TresFortTests/Fixtures/ExerciseGroups.json") }.first(File::isFile)
        Json.parseToJsonElement(fixtures.readText()).jsonObject
    }
    private fun workout(): JsonObject {
        val slots = example.rows("slots").toMutableList()
        example.rows("groups").forEachIndexed { index, group ->
            group.getValue("member_indices").jsonArray.forEach { member ->
                val i = member.jsonPrimitive.int
                slots[i] = JsonObject(slots[i] + buildJsonObject {
                    put("group_id", "group-$index"); put("group_transition_seconds", group.long("transition_rest"))
                    put("group_rest_seconds", group.long("round_rest"))
                })
            }
        }
        return buildJsonObject { put("id", "lift"); put("exercises", JsonArray(slots)) }
    }
    private fun journal(s: LiftScope = scope, observed: JsonObject? = null, certified: Boolean = true) =
        LiftJournal.start(s, "plan", 5, workout(), observed, emptyList(), certified)
    private fun session(slot: Int = 0, attempt: Long = 0, status: String = "planned"): JsonObject = buildJsonObject {
        put("id", "session"); put("user_id", scope.account); put("date", scope.date); put("slot", slot)
        put("status", status); put("workout_id", "lift"); put("plan_id", "plan"); put("attempt", attempt); put("updated_at", 10)
    }

    @Test fun alternatingRoundsUsePhysicalSetIdsAndDistinctRests() {
        var state = journal()
        val order = mutableListOf<Int>()
        val spans = mutableListOf<Long>()
        for (i in 1..8) {
            val ex = state.next()!!
            order += state.slots.indexOf(ex)
            state = state.log(ex.id(), 8, 22.5, null, 5000)
            spans += (state.restUntil - 5000).coerceAtLeast(0L) / 1000
        }
        assertEquals(example["execution_indices"]!!.jsonArray.map { it.jsonPrimitive.int }, order)
        assertEquals(listOf(0L, 30L, 0L, 30L, 15L, 60L, 15L, 0L), spans)
        assertNull(state.next())
        assertEquals(8, state.visibleSets().map { it.id() }.toSet().size)
        assertEquals(4, state.visibleSets().count { it.flag("is_warmup") })
        assertEquals(5L, state.visibleSets()[0].getValue("prescription").jsonObject.long("version"))
    }

    @Test fun checkpointRetainsIdsAndGuardedRowsAfterLostReplies() {
        val start = journal()
        val started = acknowledge(start, start.operations.single(), session())
        val created = started.log(started.next()!!.id(), 8, 25.0, 7.0, 4500)
        val saved = Json.decodeFromString<LiftJournal>(Json.encodeToString(LiftJournal.serializer(), created))
        val intent = saved.operations.single()
        val remote = JsonObject(intent.body + buildJsonObject {
            put("user_id", scope.account); put("session_id", "session"); put("updated_at", 10)
        })
        val cached = saved.observed(listOf(remote))
        assertEquals(listOf(intent), cached.operations)
        assertEquals(1, cached.visibleSets().size)
        val ack = buildJsonObject { put("set", remote); put("session", session(status = "in_progress")); put("deduped", true) }
        val wrong = JsonObject(ack + ("session" to session(attempt = 1)))
        assertFails { acknowledge(cached, intent, wrong) }
        val logged = acknowledge(cached, intent, ack)
        assertTrue(logged.operations.isEmpty())
        assertEquals(1, logged.visibleSets().size)
        val corrected = logged.correct(remote, buildJsonObject { put("reps", 6) })
        val op = corrected.operations.single()
        assertEquals(10L, op.body.long("expected_updated_at"))
        val current = JsonObject(remote + buildJsonObject { put("updated_at", 11); put("reps", 6) })
        fun fresh(row: JsonObject, sess: JsonObject = session()) = buildJsonObject {
            put("sets", JsonArray(listOf(row))); put("sessions", JsonArray(listOf(sess)))
        }
        assertNull(verifyCommitted(corrected, op, fresh(remote)))
        assertNull(verifyCommitted(corrected, op, fresh(current, session(attempt = 1))))
        assertEquals(current, verifyCommitted(corrected, op, fresh(current)))
        assertEquals(current, acknowledge(corrected, op, current).rows[intent.id])
    }

    @Test fun neverStartsFromUnknownOrSiblingAttempts() {
        assertFails { journal(certified = false) }
        assertFails { journal(scope.copy(slot = 1)) }
        assertFails { journal(scope.copy(slot = 1), session(slot = 2)) }
        assertFails { journal(observed = session(status = "discarded")) }
        assertFails { journal(observed = JsonObject(session() - "attempt")) }
        val first = journal(scope.copy(slot = 1), session(slot = 1, attempt = 3))
        assertEquals(3, first.operations.single().body.long("expected_attempt")?.toInt())
        assertFails { acknowledge(first, first.operations.single(), session()) }
    }

    @Test fun discardSupersedesUnsentWorkAndRestartBindsOnlyTheNextAttempt() {
        val first = journal(observed = session(attempt = 4))
        val logged = first.log(first.next()!!.id(), 8, 0.0, null, 599L).finish("note", null, true)
        val discarding = logged.discard()
        assertEquals(listOf("start", "discard"), discarding.operations.map { it.action })
        val claimed = acknowledge(discarding, discarding.operations.first(), session(attempt = 4))
        val old = session(attempt = 4, status = "discarded")
        assertTrue(acknowledge(claimed, claimed.operations.single(), old).finished)
        val restart = LiftJournal.start(scope, "plan", 5, workout(), old, emptyList(), true, restartDiscarded = true)
        assertTrue(restart.pendingRestart(old))
        assertFalse(restart.pendingRestart(session(slot = 1, attempt = 4, status = "discarded")))
        assertEquals(5L, restart.attempt)
        assertEquals(4L, restart.operations.first().body.long("expected_attempt"))
        assertFails { acknowledge(restart, restart.operations.first(), session(attempt = 4)) }
        assertEquals(5L, acknowledge(restart, restart.operations.first(), session(attempt = 5)).attempt)
    }

    @Test fun fullSnapshotRemovesAbsentSetsOnlyAfterTheirAcknowledgementWatermark() {
        val start = journal(observed = session())
        val row = buildJsonObject {
            put("id", "set"); put("user_id", scope.account); put("session_id", "session"); put("updated_at", 200)
        }
        val saved = start.observed(listOf(row))
        assertEquals(1, saved.observed(emptyList(), 199).visibleSets().size)
        val removed = saved.observed(emptyList(), 300)
        assertTrue(removed.visibleSets().isEmpty())
        assertTrue(removed.observed(listOf(row)).visibleSets().isEmpty())
    }

    @Test fun movementSwapClearsOriginalLoadAndIgnoresAnEditedBaseSlot() {
        val original = workout().rows("exercises")[2]
        val replacement = JsonObject(original + buildJsonObject {
            put("exercise_id", "ex_pushup"); put("exercise_name", "Push-Up"); put("target_weight", JsonNull)
        })
        val swaps = buildJsonObject {
            put("attempt", 0); put("revision", 1); put("entries", JsonArray(listOf(buildJsonObject {
                put("original", original); put("replacement", replacement)
            })))
        }
        val source = JsonObject(session() + ("exercise_swaps" to JsonPrimitive(swaps.toString())))
        val saved = journal(observed = source)
        assertEquals(replacement, saved.effective(original))
        val edited = JsonObject(original + ("rest_seconds" to JsonPrimitive(1200)))
        assertEquals(edited, saved.effective(edited))
    }

    @Test fun terminalFeedbackIsGuardedAndSurvivesRestart() {
        val start = journal()
        val state = acknowledge(start, start.operations.single(), session())
        val draft = state.draft("notes", "Challenging")
        val changedElsewhere = JsonObject(session() + ("notes" to JsonPrimitive("Another device")))
        val finishing = draft.copy(session = changedElsewhere).finish("Challenging", 7, true)
        val op = finishing.operations.single()
        assertTrue(finishing.closing)
        assertFails { finishing.log(finishing.next()!!.id(), 10, 0.0, null, 123L) }
        assertEquals(JsonNull, op.body["expected_feedback"]!!.jsonObject["notes"])
        val result = JsonObject(session(status = "completed") + buildJsonObject {
            put("notes", "Challenging"); put("perceived_fatigue", 7)
        })
        assertEquals(result, verifyCommitted(finishing, op, buildJsonObject { put("sessions", JsonArray(listOf(result))) }))
        assertTrue(acknowledge(finishing, op, result).finished)
    }

    @Test fun offlineRelaunchAfterStartAckIsNotAMismatchWhileSnapshotPredatesSession() {
        val start = journal()
        val confirmed = JsonObject(session(status = "in_progress") + ("updated_at" to JsonPrimitive(500L)))
        val afterStart = acknowledge(start, start.operations.single(), confirmed)
        // Cold relaunch (mountedIdentity = null) while cached snapshot (observedAt = 400) predates the ACK (500):
        assertFalse(
            isLiftStateMismatch(
                saved = afterStart,
                planId = "plan",
                workout = afterStart.workout,
                session = null,
                certified = true,
                mountedIdentity = null,
                observedAt = 400L,
            )
        )
        // If a NEWER snapshot (observedAt = 600 > 500) still has session == null, flag mismatch for live check:
        assertTrue(
            isLiftStateMismatch(
                saved = afterStart,
                planId = "plan",
                workout = afterStart.workout,
                session = null,
                certified = true,
                mountedIdentity = null,
                observedAt = 600L,
            )
        )
    }

    @Test fun focusAllowsLoggingExercisesOutOfOrderAndAutoAdvancesWhenDone() {
        // 1. Out-of-order superset group alternates within the group, then clears focus when the group finishes.
        val start = journal()
        val bench = start.slots[2]
        val row = start.slots[3]
        var state = start.focus(bench.id())
        assertEquals(bench.id(), state.activeSlot()?.id())
        assertEquals(row.id(), state.upcomingAfter(bench)?.id())
        state = state.log(bench.id(), 8, 45.0, 8.0, 1000L, notes = "Felt solid")
        assertEquals(row.id(), state.activeSlot()?.id())
        assertEquals("Felt solid", state.visibleSets().last().string("notes"))
        state = state.log(row.id(), 8, 45.0, null, 1001L)
        state = state.log(bench.id(), 8, 45.0, null, 1002L)
        state = state.log(row.id(), 8, 45.0, null, 1003L)
        assertNull(state.focusedSlotId)
        assertEquals(start.slots[0].id(), state.activeSlot()?.id())

        // 2. Out-of-order standalone exercise clears focus as soon as its target sets are met.
        val standaloneWorkout = buildJsonObject {
            put("id", "lift")
            put("exercises", JsonArray(listOf(
                buildJsonObject {
                    put("id", "s1"); put("exercise_id", "ex_a"); put("exercise_name", "A")
                    put("order_index", 0); put("target_sets", 2); put("target_reps", 8); put("target_weight", 20)
                },
                buildJsonObject {
                    put("id", "s2"); put("exercise_id", "ex_b"); put("exercise_name", "B")
                    put("order_index", 1); put("target_sets", 2); put("target_reps", 10); put("target_weight", 30)
                },
            )))
        }
        var solo = LiftJournal.start(scope, "plan", 5, standaloneWorkout, null, emptyList(), true).focus("s2")
        assertEquals("s2", solo.activeSlot()?.id())
        solo = solo.log("s2", 10, 30.0, null, 2000L)
        assertEquals("s2", solo.activeSlot()?.id())
        solo = solo.log("s2", 10, 30.0, null, 2001L)
        assertNull(solo.focusedSlotId)
        assertEquals("s1", solo.activeSlot()?.id())
    }

    @Test fun pendingOfflineLogCanBeEditedOrRemovedBeforeTransmissionButNotAfterAttempt() {
        val start = journal()
        val slotId = start.next()!!.id()
        val logged = start.log(slotId, 8, 530.0, null, 2000L)
        val setId = logged.operations.last().id
        assertTrue(logged.canEditPendingLog(setId, attemptedOpIds = emptySet()))
        // Even if setId were somehow listed, sessionId == null proves it was never transmitted.
        assertTrue(logged.canEditPendingLog(setId, attemptedOpIds = setOf(setId)))

        val edited = logged.editPendingLog(setId, buildJsonObject { put("weight", 53.0); put("reps", 10) })
        assertEquals(53.0, edited.visibleSets().single().number("weight"))
        assertEquals(10L, edited.visibleSets().single().long("reps"))

        val removed = edited.editPendingLog(setId, buildJsonObject { put("deleted", true) })
        assertTrue(removed.visibleSets().isEmpty())
        assertEquals(listOf("start"), removed.operations.map { it.action })

        // Once start is acknowledged, an attempted log op is locked for byte-identical retry.
        val started = acknowledge(start, start.operations.single(), session(status = "in_progress"))
        val queued = started.log(slotId, 8, 50.0, null, 3000L)
        val queuedId = queued.operations.single().id
        assertTrue(queued.canEditPendingLog(queuedId, attemptedOpIds = emptySet()))
        assertFalse(queued.canEditPendingLog(queuedId, attemptedOpIds = setOf(queuedId)))
        assertFails { queued.editPendingLog(queuedId, buildJsonObject { put("reps", 9) }, attemptedOpIds = setOf(queuedId)) }
    }

    @Test fun lastTimePerformancePicksLatestMatchingWorkingSetFromPriorSession() {
        val sets = listOf(
            // Warm-up should be ignored
            buildJsonObject {
                put("id", "w1"); put("session_id", "prev2"); put("exercise_id", "ex_squat")
                put("reps", 10); put("weight", 25.0); put("weight_unit", "lb"); put("is_warmup", true)
                put("is_timed", false); put("logged_at", 9000L)
            },
            // Current session should be ignored
            buildJsonObject {
                put("id", "cur"); put("session_id", "current"); put("exercise_id", "ex_squat")
                put("reps", 8); put("weight", 60.0); put("weight_unit", "lb"); put("is_warmup", false)
                put("is_timed", false); put("logged_at", 10000L)
            },
            // Deleted set should be ignored
            buildJsonObject {
                put("id", "del"); put("session_id", "prev2"); put("exercise_id", "ex_squat")
                put("reps", 12); put("weight", 80.0); put("weight_unit", "lb"); put("is_warmup", false)
                put("is_timed", false); put("logged_at", 8000L); put("deleted_at", 8500L)
            },
            // Earlier working set
            buildJsonObject {
                put("id", "old"); put("session_id", "prev1"); put("exercise_id", "ex_squat")
                put("reps", 8); put("weight", 44.0); put("weight_unit", "lb"); put("is_warmup", false)
                put("is_timed", false); put("logged_at", 4000L)
            },
            // Latest prior working set -> winner
            buildJsonObject {
                put("id", "win"); put("session_id", "prev2"); put("exercise_id", "ex_squat")
                put("reps", 8); put("weight", 48.0); put("weight_unit", "lb"); put("is_warmup", false)
                put("is_timed", false); put("logged_at", 7000L)
            },
        )
        val perf = lastTimePerformance("ex_squat", sets, excludeSessionId = "current", isTimed = false, locale = Locale.US)
        assertNotNull(perf)
        assertEquals("8 × 48 lb", perf.label)
        assertEquals(48.0, perf.weight)
        assertEquals(8, perf.reps)
    }

    @Test fun freestyleJournalStartsAddsExercisesLogsWithNullTemplateIdAndAcceptsFreestyleSession() {
        val exercise = buildJsonObject {
            put("id", "ex_rdl"); put("name", "Romanian deadlift"); put("modality", "weight")
        }
        val started = LiftJournal.startFreestyle(
            scope = scope,
            planId = "plan",
            version = 5,
            session = null,
            sets = emptyList(),
            certified = true,
            initialSlots = listOf(freestyleSlotFromCatalog(exercise, 0)),
        )
        assertTrue(started.freestyle)
        assertEquals("freestyle", started.operations.single().body.string("kind"))
        val freestyleSession = buildJsonObject {
            put("id", "free-1"); put("user_id", scope.account); put("date", scope.date); put("slot", 0)
            put("status", "in_progress"); put("workout_id", JsonNull); put("plan_id", "plan")
            put("kind", "freestyle"); put("attempt", 0); put("updated_at", 50)
        }
        val acked = acknowledge(started, started.operations.single(), freestyleSession)
        val logged = acked.log("ex_rdl", 10, 95.0, 7.5, 6000L)
        val opBody = logged.operations.single().body
        assertEquals(JsonNull, opBody["template_exercise_id"])
        assertNull(opBody["prescription"])
        assertEquals("ex_rdl", opBody.string("exercise_id"))
        assertEquals(1, logged.count(logged.slots.single()))

        val second = buildJsonObject {
            put("id", "ex_plank"); put("name", "Plank"); put("modality", "timed")
        }
        val withSecond = logged.addFreestyleExercise(second)
        assertEquals(2, withSecond.slots.size)
        assertEquals("ex_plank", withSecond.activeSlot()?.id())
        assertTrue(withSecond.activeSlot()!!.timed())
    }

    @Test fun catalogFilterExcludesOutdoorRunCurrentExerciseAndIncompatibleMeasures() {
        val catalog = listOf(
            buildJsonObject { put("id", "ex_outdoor_run"); put("name", "Outdoor Run"); put("modality", "cardio"); put("unit", "sec") },
            buildJsonObject { put("id", "ex_squat"); put("name", "Goblet Squat"); put("modality", "weight"); put("primary_muscle", "quads") },
            buildJsonObject { put("id", "ex_rdl"); put("name", "Romanian Deadlift"); put("modality", "weight"); put("primary_muscle", "hamstrings") },
            buildJsonObject { put("id", "ex_plank"); put("name", "Plank"); put("modality", "timed"); put("unit", "sec") },
        )
        val repSwaps = filterExerciseCatalog(catalog, query = "", excludeExerciseId = "ex_squat", requireTimed = false)
        assertEquals(listOf("ex_rdl"), repSwaps.map { it.id() })

        val timedSwaps = filterExerciseCatalog(catalog, query = "", excludeExerciseId = null, requireTimed = true)
        assertEquals(listOf("ex_plank"), timedSwaps.map { it.id() })

        val freestyle = filterExerciseCatalog(catalog, query = "ham", excludeExerciseId = null, requireTimed = null)
        assertEquals(listOf("ex_rdl"), freestyle.map { it.id() })
    }

    @Test fun canonicalLoadFormattingAndParsingWorkUnderDecimalCommaLocale() {
        val original = Locale.getDefault()
        Locale.setDefault(Locale.GERMANY)
        try {
            assertEquals("2.5", formatCanonicalNumber(2.5))
            assertEquals("20", formatCanonicalNumber(20.0))
            assertEquals("-12.5", formatCanonicalNumber(-12.5))
            assertEquals(2.5, parseLoadInput("2.5"))
            assertEquals(2.5, parseLoadInput("2,5"))
            assertEquals(-12.5, parseLoadInput("-12,5"))
            assertNull(parseLoadInput("1,2,3"))
            assertNull(parseLoadInput(""))
            // Display stays localized while canonical state remains dot-decimal and parseable.
            assertEquals("2,5", formatLoadNumber(2.5, Locale.GERMANY))
            assertEquals(2.5, parseLoadInput(formatCanonicalNumber(2.5)))
        } finally {
            Locale.setDefault(original)
        }
    }

    @Test fun resumingFreestyleRestoresCatalogModalityAndSupportsAssistedLoads() {
        val freestyleSession = buildJsonObject {
            put("id", "free-assisted"); put("user_id", scope.account); put("date", scope.date); put("slot", 0)
            put("status", "in_progress"); put("workout_id", JsonNull); put("plan_id", "plan")
            put("kind", "freestyle"); put("attempt", 0); put("updated_at", 50)
        }
        val assistedSet = buildJsonObject {
            put("id", "s-assist"); put("user_id", scope.account); put("session_id", "free-assisted")
            put("exercise_id", "ex_pullup"); put("reps", 6); put("weight", -25.0); put("weight_unit", "lb")
            put("is_timed", false); put("is_warmup", false); put("logged_at", 100); put("updated_at", 100)
        }
        val pullupCatalog = buildJsonObject {
            put("id", "ex_pullup"); put("name", "Pull-Up"); put("modality", "bw"); put("laterality", "bilateral")
        }

        // 1. Resuming with catalog metadata restores exact modality and name.
        val withCatalog = LiftJournal.startFreestyle(
            scope = scope,
            planId = "plan",
            version = 5,
            session = freestyleSession,
            sets = listOf(assistedSet),
            certified = true,
            catalogById = mapOf("ex_pullup" to pullupCatalog),
        )
        val catalogSlot = withCatalog.slots.single()
        assertEquals("bw", catalogSlot.string("exercise_modality"))
        assertEquals("Pull-Up", catalogSlot.string("exercise_name"))
        assertEquals(-25.0, withCatalog.log("ex_pullup", 6, -25.0, null, 200L).operations.single().body.number("weight"))

        // 2. Resuming offline without catalog still infers bw for assisted loads, and re-selecting from catalog upgrades metadata.
        val offlineResumed = LiftJournal.startFreestyle(
            scope = scope,
            planId = "plan",
            version = 5,
            session = freestyleSession,
            sets = listOf(assistedSet),
            certified = true,
        )
        assertEquals("bw", offlineResumed.slots.single().string("exercise_modality"))
        assertEquals(-20.0, offlineResumed.log("ex_pullup", 8, -20.0, null, 300L).operations.single().body.number("weight"))
        val upgraded = offlineResumed.addFreestyleExercise(pullupCatalog)
        assertEquals("Pull-Up", upgraded.slots.single().string("exercise_name"))
        assertEquals("bilateral", upgraded.slots.single().string("exercise_laterality"))
    }

    @Test fun freestyleNeverReusesDiscardedOrOccupiedSlotZero() {
        val date = java.time.LocalDate.parse("2026-09-08")
        // Empty rest day -> slot 0 is free.
        assertTrue(canStartFreestyleOnPrimarySlot(emptyList(), null, null, emptySet(), date))

        // Discarded slot-zero session hidden by calendar projection -> must allocate additional slot.
        val discarded = session(slot = 0, attempt = 0, status = "discarded")
        assertFalse(canStartFreestyleOnPrimarySlot(listOf(discarded), null, null, emptySet(), date))

        // Scheduled recurring workout on slot 0 -> must allocate additional slot.
        assertFalse(canStartFreestyleOnPrimarySlot(emptyList(), null, "lift", emptySet(), date))

        // Unfinished offline draft on slot 0 -> must allocate additional slot.
        assertFalse(canStartFreestyleOnPrimarySlot(emptyList(), null, null, setOf(0), date))

        // Discarded session on slot 1 does NOT block an empty slot 0.
        val discardedSlot1 = session(slot = 1, attempt = 0, status = "discarded")
        assertTrue(canStartFreestyleOnPrimarySlot(listOf(discardedSlot1), null, null, emptySet(), date))
    }
}
