package com.nmarkspdx.tresfort.member

import kotlin.test.*

class MemberLinksTest {
    private val request = "a".repeat(64)

    @Test fun invitesAcceptTheTwoRegisteredHosts() {
        for (host in listOf("tresfort.app", "tres-fort.nmarkspdx.workers.dev")) {
            assertEquals(MemberLink.Invite("ABC234"), parseMemberLink("https://$host/join/ABC234"))
        }
        assertNull(parseMemberLink("https://tresfort.app.example/join/ABC234"))
        assertNull(parseMemberLink("https://member@tresfort.app/join/ABC234"))
        assertNull(parseMemberLink("http://tresfort.app/join/ABC234"))
        assertNull(parseMemberLink("https://tresfort.app/join/ABC23I"))
    }

    @Test fun coachReviewRequiresCanonicalHttpsAndAnUnambiguousRequest() {
        val url = "https://tresfort.app/coach/authorize?request=$request"
        assertEquals(MemberLink.Coach(request), parseMemberLink(url))
        assertNull(parseMemberLink("$url&request=$request"))
        assertNull(parseMemberLink("$url#fragment"))
        assertNull(parseMemberLink(url.replace("tresfort.app", "tres-fort.nmarkspdx.workers.dev")))
        assertNull(parseMemberLink(url.replace(request, "anything")))
    }

    @Test fun onlyKnownProviderReturnsCanPresentConfirmation() {
        val completion = "x".repeat(43)
        assertEquals(MemberLink.Connection(Provider.WHOOP, completion),
            parseMemberLink("tresfort://whoop-connected?completion=$completion"))
        assertEquals(MemberLink.Connection(Provider.INTERVALS, null),
            parseMemberLink("tresfort://intervals-connected?error=denied"))
        assertEquals(MemberLink.Connection(Provider.WHOOP, null),
            parseMemberLink("tresfort://whoop-connected?completion=$completion&completion=$completion"))
        assertNull(parseMemberLink("tresfort://unknown-connected?completion=$completion"))
        assertNull(parseMemberLink("tresfort://whoop-connected/other?completion=$completion"))
        assertFalse(Provider.WHOOP.accepts("https://api.prod.whoop.com.example/oauth/oauth2/auth"))
        assertTrue(Provider.INTERVALS.accepts("https://intervals.icu/oauth/authorize?state=x"))
    }

    @Test fun disclosureUsesTheRegisteredHttpsAddress() {
        assertNull(verifiedRecipient("javascript:void(0)"))
        assertNull(verifiedRecipient("https://chatgpt.com@untrusted.test/cb"))
        assertEquals("ChatGPT, operated by OpenAI", recipientName(verifiedRecipient("https://auth.openai.com/callback")!!))
        assertEquals("The app at openai.com.test and its configured model provider",
            recipientName(verifiedRecipient("https://openai.com.test/callback")!!))
    }
}
