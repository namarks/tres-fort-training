package com.nmarkspdx.tresfort

import java.util.Base64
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
        val raw = Base64.getDecoder().decode(first.removePrefix(AesGcmEnvelope.PREFIX))
        raw[raw.lastIndex] = (raw[raw.lastIndex].toInt() xor 0x01).toByte()
        val tampered = AesGcmEnvelope.PREFIX + Base64.getEncoder().encodeToString(raw)
        assertFails { AesGcmEnvelope.open(key, aad, tampered) }
    }

    @Test fun legacyPlaintextPassesThroughUnchangedForMigration() {
        val key = testKey()
        val legacy = "legacy-plaintext-payload"
        assertEquals(legacy, AesGcmEnvelope.open(key, "run_body:member:id", legacy))
    }
}
