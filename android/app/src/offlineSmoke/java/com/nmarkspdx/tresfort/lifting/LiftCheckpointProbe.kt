package com.nmarkspdx.tresfort.lifting

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.IBinder
import android.os.Parcel
import android.os.Process
import kotlinx.serialization.json.*

/** Test APK overlay. Android starts this non-exported service in its own process. */
class LiftCheckpointProbe : Service() {
    private val reader = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            if (code != IBinder.FIRST_CALL_TRANSACTION || reply == null) return super.onTransact(code, data, reply, flags)
            check(Binder.getCallingUid() == Process.myUid())
            val account = requireNotNull(data.readString())
            require(account.startsWith("smoke-lifting-"))
            val scope = LiftScope(account, requireNotNull(data.readString()), data.readInt())
            val journal = LiftStore(this@LiftCheckpointProbe, scope).read()
            reply.writeNoException()
            reply.writeInt(Process.myPid())
            reply.writeString(journal?.let { Json.encodeToString(LiftJournal.serializer(), it) })
            return true
        }
    }

    override fun onBind(intent: Intent?): IBinder = reader
}
