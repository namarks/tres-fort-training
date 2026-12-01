package com.nmarkspdx.tresfort

import javax.crypto.KeyGenerator
import kotlin.test.*

class SessionStorageEnvelopeTest {
    private fun testKey() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    @Test fun sealAndOpenRoundTripWithFreshIvAndAadBinding() {
        val key = testKey()
        val aad = "lift:member-1:2026-12-01:0"
        val secret = """{"weight":225,"notes":"Felt strong"}"""

        val first = AesGcmEnvelope.seal(key, aad, secret)
        val second = AesGcmEnvelope.seal(key, aad, secret)
        assertTrue(first.startsWith(AesGcmEnvelope.PREFIX))
        assertNotEquals(first, second)
        assertFalse(first.contains("225"))
        assertEquals(secret, AesGcmEnvelope.open(key, aad, first))
        assertEquals(secret, AesGcmEnvelope.open(key, aad, second))

        // Different account or slot AAD must fail authentication.
        assertFails { AesGcmEnvelope.open(key, "lift:member-2:2026-12-01:0", first) }
        assertFails { AesGcmEnvelope.open(key, "lift:member-1:2026-12-01:1", first) }

        // Tampered ciphertext must fail authentication.
        val chars = first.toCharArray()
        val idx = chars.lastIndex - 2
        chars[idx] = if (chars[idx] == 'A') 'B' else 'A'
        assertFails { AesGcmEnvelope.open(key, aad, String(chars)) }
    }

    @Test fun legacyPlaintextPassesThroughUnchangedForMigration() {
        val key = testKey()
        val legacy = "legacy-plaintext-payload"
        assertEquals(legacy, AesGcmEnvelope.open(key, "run_body:member:id", legacy))
    }
}
