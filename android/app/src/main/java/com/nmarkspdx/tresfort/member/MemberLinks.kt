package com.nmarkspdx.tresfort.member

import java.net.URI
import java.net.URLDecoder

internal enum class Provider(val label: String, val key: String, val authorization: String) {
    INTERVALS("Intervals.icu", "intervals", "https://intervals.icu/oauth/authorize"),
    WHOOP("WHOOP", "whoop", "https://api.prod.whoop.com/oauth/oauth2/auth"),
    GARMIN("Garmin Connect", "garmin", "https://connect.garmin.com/oauth2Confirm");

    fun accepts(url: String): Boolean = runCatching {
        val uri = URI(url)
        val expected = URI(authorization)
        uri.scheme == expected.scheme && uri.rawAuthority == expected.rawAuthority &&
            uri.rawPath == expected.rawPath && uri.rawFragment == null
    }.getOrDefault(false)
}

internal sealed interface MemberLink {
    data class Invite(val code: String) : MemberLink
    data class Coach(val request: String) : MemberLink
    data class Connection(val provider: Provider, val completion: String?, val denied: Boolean = false) : MemberLink
}

internal val invitePattern = Regex("[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}")
internal fun parseMemberLink(value: String): MemberLink? = runCatching {
    val uri = URI(value)
    if (uri.rawFragment != null || uri.userInfo != null || uri.port != -1) return null
    val query = uri.rawQuery.orEmpty().split('&').filter { '=' in it }.map {
        URLDecoder.decode(it.substringBefore('='), "UTF-8") to URLDecoder.decode(it.substringAfter('='), "UTF-8")
    }
    fun one(key: String) = query.filter { it.first == key }.singleOrNull()?.second
    if (uri.scheme == "https" && uri.host in setOf("tresfort.app", "tres-fort.nmarkspdx.workers.dev")) {
        val code = uri.rawPath.removePrefix("/join/")
        if (uri.rawPath.startsWith("/join/") && invitePattern.matches(code)) return MemberLink.Invite(code)
        if (uri.host == "tresfort.app" && uri.rawPath == "/coach/authorize") {
            return one("request")?.takeIf { it.matches(Regex("[a-f0-9]{64}")) }?.let(MemberLink::Coach)
        }
    }
    if (uri.scheme == "tresfort" && uri.rawPath.isNullOrEmpty()) {
        val provider = Provider.entries.firstOrNull { uri.host == it.key + "-connected" } ?: return null
        if (provider == Provider.GARMIN) {
            val field = query.singleOrNull() ?: return null
            if ('&' in uri.rawQuery.orEmpty()) return null
            return when (field.first) {
                "completion" -> field.second.takeIf { it.matches(Regex("[A-Za-z0-9_-]{43}")) }
                    ?.let { MemberLink.Connection(provider, it) }
                "error" -> MemberLink.Connection(provider, null, field.second == "access_denied")
                else -> null
            }
        }
        return MemberLink.Connection(provider, one("completion")?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{43}")) })
    }
    null
}.getOrNull()

internal fun verifiedRecipient(url: String?): URI? = runCatching { URI(url) }.getOrNull()
    ?.takeIf { it.scheme == "https" && it.host != null && it.userInfo == null && it.rawFragment == null }

internal fun recipientName(uri: URI): String {
    val host = uri.host.lowercase()
    fun belongsTo(domain: String) = host == domain || host.endsWith(".$domain")
    return when {
        belongsTo("claude.ai") || belongsTo("anthropic.com") -> "Claude, operated by Anthropic"
        belongsTo("chatgpt.com") || belongsTo("openai.com") -> "ChatGPT, operated by OpenAI"
        belongsTo("meta.ai") || belongsTo("meta.com") -> "Meta AI, operated by Meta"
        else -> "The app at $host and its configured model provider"
    }
}
