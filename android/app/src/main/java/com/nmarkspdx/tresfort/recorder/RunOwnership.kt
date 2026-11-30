package com.nmarkspdx.tresfort.recorder

import java.util.UUID

internal data class RunPermit(val owner: String, val generation: String)

/** Only the login store can open a generation. Admission and revocation share this lock
 * so a service cannot publish itself after sign-out has already looked for it. */
internal class RunOwnership {
    @Volatile private var current: RunPermit? = null

    @Synchronized fun activate(owner: String) {
        current = RunPermit(owner, UUID.randomUUID().toString())
    }

    fun forOwner(owner: String) = current?.takeIf { it.owner == owner }
    fun accepts(permit: RunPermit) = current == permit

    @Synchronized fun whileCurrent(permit: RunPermit, work: () -> Unit): Boolean {
        if (!accepts(permit)) return false
        work()
        return true
    }

    @Synchronized fun revoke(owner: String): RunPermit? {
        val previous = forOwner(owner) ?: return null
        current = null
        return previous
    }
}
