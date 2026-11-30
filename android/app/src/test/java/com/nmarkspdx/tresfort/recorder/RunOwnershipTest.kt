package com.nmarkspdx.tresfort.recorder

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.test.*

class RunOwnershipTest {
    @Test fun queuedStartAndCallbacksCannotReopenSignedOutGeneration() {
        val gate = RunOwnership()
        gate.activate("first")
        val stale = requireNotNull(gate.forOwner("first"))
        gate.revoke("first")
        assertFalse(gate.whileCurrent(stale) { fail("Started GPS after logout") })
        gate.activate("second")
        assertFalse(gate.whileCurrent(stale) { fail("Delivered the first member's location") })
        gate.activate("first")
        assertNotEquals(stale, gate.forOwner("first"))
        assertFalse(gate.whileCurrent(stale) { fail("Replayed an earlier login") })
    }

    @Test fun signOutSeesEveryAdmittedStartupBeforeCancellingIt() {
        val gate = RunOwnership()
        gate.activate("first")
        val permit = requireNotNull(gate.forOwner("first"))
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(2)
        var installed = false
        try {
            val start = executor.submit<Boolean> {
                gate.whileCurrent(permit) {
                    entered.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    installed = true
                }
            }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            val attempted = CountDownLatch(1)
            val signOut = executor.submit<Boolean> {
                attempted.countDown()
                gate.revoke("first") == permit && installed
            }
            assertTrue(attempted.await(5, TimeUnit.SECONDS))
            assertFailsWith<TimeoutException> { signOut.get(100, TimeUnit.MILLISECONDS) }
            release.countDown()
            assertTrue(start.get(5, TimeUnit.SECONDS))
            assertTrue(signOut.get(5, TimeUnit.SECONDS))
            assertFalse(gate.whileCurrent(permit) { fail("Accepted callback after revocation") })
        } finally {
            release.countDown()
            executor.shutdownNow()
        }
    }
}
