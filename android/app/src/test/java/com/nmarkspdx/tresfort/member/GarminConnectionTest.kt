package com.nmarkspdx.tresfort.member

import kotlin.test.*
import kotlinx.serialization.json.*

class GarminConnectionTest {
    @Test fun onlyAnExplicitMemberServerVerdictOpensGarmin() {
        assertFalse(garminAvailable(null))
        assertFalse(garminAvailable(buildJsonObject { put("configured", true) }))
        assertFalse(garminAvailable(buildJsonObject { put("configured", true); put("android_available", false) }))
        assertFalse(garminAvailable(buildJsonObject { put("configured", false); put("android_available", true) }))
        assertFalse(garminAvailable(buildJsonObject { put("configured", true); put("android_available", "true") }))
        val enabled = buildJsonObject { put("configured", true); put("android_available", true) }
        assertFalse(garminAvailable(enabled, buildEnabled = false))
        assertTrue(garminAvailable(enabled, buildEnabled = true))
    }

    @Test fun onlyGarminsExactAuthorizationPageCanBeOpened() {
        val expected = "https://connect.garmin.com/oauth2Confirm"
        assertTrue(Provider.GARMIN.accepts("$expected?state=abc&code_challenge_method=S256"))
        for (url in listOf(expected.replace("https", "http"), expected.replace(".com", ".com.other.test"),
            expected.replace(".com", ".com:444"), expected.replace(".com", ".com@other.test"), "$expected/", "$expected#fragment")) {
            assertFalse(Provider.GARMIN.accepts(url), url)
        }
    }

    @Test fun callbackRequiresTheExactReturnHostAndOneWellFormedCompletion() {
        val token = "a".repeat(43)
        val base = "tresfort://garmin-connected"
        assertEquals(MemberLink.Connection(Provider.GARMIN, token), parseMemberLink("$base?completion=$token"))
        assertEquals(MemberLink.Connection(Provider.GARMIN, null, denied = true), parseMemberLink("$base?error=access_denied"))
        for (url in listOf("$base/?completion=$token", "$base.test?completion=$token", "$base?completion=short",
            "$base?completion=$token&error=bad", "$base?completion=$token#fragment", "$base?token=$token",
            "$base?completion=$token&junk", "$base?completion=$token&completion=$token")) {
            assertNull(parseMemberLink(url), url)
        }
    }
}
