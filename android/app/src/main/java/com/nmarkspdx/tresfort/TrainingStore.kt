package com.nmarkspdx.tresfort

import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.util.Base64
import java.util.UUID
import com.nmarkspdx.tresfort.lifting.*
import com.nmarkspdx.tresfort.recorder.RunRecordingService
import com.nmarkspdx.tresfort.activity.clearActivityData
import com.nmarkspdx.tresfort.plan.clearPlanEdits
import com.nmarkspdx.tresfort.reminders.TrainingReminders
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.io.IOException
import java.security.SecureRandom
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.*

internal data class AppState(
    val starting: Boolean = true,
    val access: MemberAccess? = null,
    val snapshot: TrainingSnapshot? = null,
    val busy: Boolean = false,
    val deletionPending: Boolean = false,
    val fresh: Boolean = false,
    val unknownGoogle: Boolean = false,
    val message: String? = null,
)

internal fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

private class Login(val id: String, @Volatile var jwt: String, @Volatile var deletionKey: String? = null,
                    @Volatile var reauthenticateDeletion: Boolean = false) {
    fun encode() = buildJsonObject {
        put("id", id)
        put("jwt", jwt)
        deletionKey?.let { put("deletion_key", it) }
        if (reauthenticateDeletion) put("deletion_reauthenticate", true)
    }
}

internal class TrainingStore private constructor(private val context: Context) {
    companion object {
        @Volatile private var shared: TrainingStore? = null
        fun get(context: Context): TrainingStore = shared ?: synchronized(this) {
            shared ?: TrainingStore(context.applicationContext).also { shared = it }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val storage = SessionStorage(context)
    private val changes = Mutex()
    private val pulls = Mutex()
    private val revocations = Mutex()
    private val model = MutableStateFlow(AppState())
    val state = model.asStateFlow()
    @Volatile private var active: Login? = null

    init {
        // The store lives for this process. When connectivity returns, retry only the active member's outbox.
        context.getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scope.launch {
                        revokePending()
                        val view = model.value
                        if (!view.busy && !view.deletionPending) view.access?.let { tryRefresh(it) }
                    }
                }
            })
        scope.launch {
            try {
                changes.withLock {
                    val saved = withContext(Dispatchers.IO) { storage.read("login") }
                    val loggingOut = saved?.let { entry -> withContext(Dispatchers.IO) {
                        queuedRevocations().any { it.text("jwt") == entry.text("jwt") }
                    } } == true
                    if (loggingOut && saved != null) withContext(Dispatchers.IO) {
                        saved.text("id")?.let {
                            RunRecordingService.suspendAccount(context, it)
                            dismissLiftNotifications(context, it)
                            storage.delete("state_" + it)
                        }
                        storage.delete("login")
                        TrainingReminders.refresh(context)
                    }
                    if (saved == null || loggingOut) model.value = AppState(starting = false)
                    else install(login(saved.text("id"), saved.text("jwt")).apply {
                        deletionKey = saved.text("deletion_key")
                        reauthenticateDeletion = saved.text("deletion_reauthenticate") == "true"
                    }, persist = false)
                }
            } catch (_: Exception) {
                withContext(Dispatchers.IO) { TrainingReminders.refresh(context) }
                model.value = AppState(starting = false, message = "Sign in again to open your training.")
            }
            revokePending()
        }
    }

    private fun login(id: String?, jwt: String?): Login {
        require(id != null && id.matches(Regex("[a-zA-Z0-9_-]{1,96}")) && !jwt.isNullOrBlank())
        return Login(id, jwt)
    }

    /** Called under changes. Only a snapshot with the authenticated account's envelope can be published. */
    private suspend fun install(session: Login, persist: Boolean) {
        val cached = withContext(Dispatchers.IO) {
            if (persist) storage.write("login", session.encode())
            runCatching { storage.read("state_" + session.id)?.let { TrainingSnapshot.restore(session.id, it) } }.getOrNull()
        }
        active = session
        if (session.deletionKey == null) RunRecordingService.activateAccount(session.id)
        val access = MemberAccess(session.id, {
            if (active !== session) throw CancellationException("Session changed")
            check(session.deletionKey == null) { "Account deletion is pending. Return to Account to finish." }
            session.jwt
        }, {
            scope.launch { signOutIfCurrent(session, expired = true) }
        })
        model.value = AppState(starting = false, access = access, snapshot = cached.takeIf { session.deletionKey == null },
            deletionPending = session.deletionKey != null)
        if (session.deletionKey == null) scope.launch { tryRefresh(access) }
        withContext(Dispatchers.IO) { TrainingReminders.refresh(context) }
    }

    suspend fun signIn(activity: Activity, create: Boolean) {
        if (model.value.starting || active != null || model.value.busy || BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) return
        if (create && !model.value.unknownGoogle) return
        model.update { it.copy(busy = true, message = null) }
        try {
            val session = googleSession(activity, create)
            changes.withLock { install(session, persist = true) }
        } catch (_: GetCredentialCancellationException) {
            model.update { it.copy(busy = false) }
        } catch (e: CancellationException) {
            model.update { it.copy(busy = false) }
            throw e
        } catch (e: Exception) {
            val unknown = e is ApiException && e.code == "no_account"
            model.update { it.copy(busy = false, unknownGoogle = unknown, message =
                if (unknown) "This Google account isn’t linked to Très Fort yet."
                else "Google sign-in didn’t finish. Please try again.") }
        }
    }

    private suspend fun googleSession(activity: Activity, create: Boolean): Login {
        val nonce = Base64.encodeToString(ByteArray(32).also(SecureRandom()::nextBytes),
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val option = GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_WEB_CLIENT_ID).setNonce(nonce).build()
        val result = CredentialManager.create(activity).getCredential(activity,
            GetCredentialRequest.Builder().addCredentialOption(option).build())
        val credential = result.credential
        require(credential is CustomCredential && credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL)
        val google = GoogleIdTokenCredential.createFrom(credential.data)
        val form = buildJsonObject {
            put("idToken", google.idToken)
            put("nonce", nonce)
            put("client", "android")
            google.displayName?.let { put("fullName", it) }
            if (create) put("create", true)
        }
        val response = WorkerHttp.send("POST", "/auth/google", null, null, "application/json") {
            it.write(form.toString().toByteArray(Charsets.UTF_8))
        }.jsonObject
        return login(response["user"]?.jsonObject?.text("id"), response.text("jwt"))
    }

    suspend fun tryRefresh(access: MemberAccess) {
        try { refresh(access) } catch (e: CancellationException) { throw e } catch (_: Exception) { /* banner set in refresh */ }
    }

    suspend fun refresh(access: MemberAccess) {
        val session = active ?: throw CancellationException("Signed out")
        pulls.withLock {
            if (model.value.access !== access || active !== session || session.deletionKey != null) throw CancellationException("Session changed")
            model.update { it.copy(busy = true, message = null) }
            try {
                renewIfNeeded(session, access)
                withContext(Dispatchers.IO) {
                    retryPendingLifts(context, session.id) { method, path, body -> access.request(method, path, body).jsonObject }
                }
                val prior = model.value.snapshot
                suspend fun pull(previous: TrainingSnapshot?): TrainingSnapshot {
                    val response = access.request("GET", "/api/state" + (previous?.syncQuery() ?: "")).jsonObject
                    return withContext(Dispatchers.Default) { TrainingSnapshot.merge(session.id, previous, response) }
                }
                val snapshot = try { pull(prior) } catch (e: IllegalArgumentException) {
                    if (prior == null) throw e
                    pull(null)
                }
                changes.withLock {
                    if (active !== session || session.deletionKey != null) throw CancellationException("Session changed")
                    withContext(Dispatchers.IO) { storage.write("state_" + session.id, snapshot.encode()); TrainingReminders.refresh(context) }
                    model.update { it.copy(snapshot = snapshot, fresh = true, busy = false, message = null) }
                }
            } catch (e: Exception) {
                if (model.value.access === access && session.deletionKey == null) model.update {
                    it.copy(busy = false, fresh = false, message = if (it.snapshot == null)
                        "Couldn’t load your training. Check your connection and try again."
                    else "Showing saved training. Refresh to check for changes.")
                }
                throw e
            }
        }
    }

    private suspend fun renewIfNeeded(session: Login, access: MemberAccess) {
        // The expiry only schedules renewal. The Worker authenticates every request.
        val claims = runCatching {
            Json.parseToJsonElement(Base64.decode(session.jwt.split('.')[1], Base64.URL_SAFE or Base64.NO_WRAP)
                .toString(Charsets.UTF_8)).jsonObject
        }.getOrNull() ?: return
        val expires = (claims["exp"] as? JsonPrimitive)?.longOrNull ?: return
        if (expires - System.currentTimeMillis() / 1000 > 7 * 86_400L) return
        val renewed = access.request("POST", "/auth/renew", JsonObject(emptyMap())).jsonObject.text("jwt")
            ?: throw IOException("Missing session")
        changes.withLock {
            if (active !== session || session.deletionKey != null) throw CancellationException("Session changed")
            withContext(Dispatchers.IO) { storage.write("login", Login(session.id, renewed).encode()) }
            session.jwt = renewed
        }
    }

    suspend fun signOut() = withContext(NonCancellable) { active?.let { signOutIfCurrent(it, expired = false) }; Unit }

    suspend fun deleteAccount(activity: Activity, access: MemberAccess) {
        val old = active ?: throw IllegalStateException("Sign in to delete your account.")
        changes.withLock {
            check(active === old && model.value.access === access) { "Account changed." }
            var key = old.deletionKey
            if (key == null || old.reauthenticateDeletion) {
                val fresh = googleSession(activity, create = false)
                if (fresh.id != old.id) {
                    scope.launch { runCatching { WorkerHttp.send("POST", "/auth/logout", fresh.jwt, fresh.id, null) } }
                    throw IllegalArgumentException("Select the Google account linked to your current Très Fort account.")
                }
                key = key ?: UUID.randomUUID().toString()
                val durable = Login(old.id, fresh.jwt, key)
                withContext(NonCancellable + Dispatchers.IO) {
                    storage.write("login", durable.encode())
                    old.jwt = fresh.jwt
                    old.deletionKey = durable.deletionKey
                    old.reauthenticateDeletion = false
                    RunRecordingService.suspendAccount(context, old.id)
                    dismissLiftNotifications(context, old.id)
                    TrainingReminders.refresh(context)
                }
                model.update { it.copy(deletionPending = true, busy = false, snapshot = null, message = null) }
            }
            val response = try {
                WorkerHttp.send("DELETE", "/api/me", old.jwt, old.id, null, deletionKey = key).jsonObject
            } catch (e: ApiException) {
                if (e.status == 404 && e.code == "account_not_found") buildJsonObject { put("ok", true) }
                else {
                    if (e.status == 401) {
                        // The Worker accepts an expired token for an existing deletion receipt.
                        // An authoritative 401 permits a new same-account confirmation next time.
                        withContext(NonCancellable + Dispatchers.IO) {
                            storage.write("login", Login(old.id, old.jwt, key, reauthenticateDeletion = true).encode())
                            old.reauthenticateDeletion = true
                        }
                        throw IOException("Confirm your Google account on the next retry.", e)
                    }
                    throw e
                }
            }
            check((response["ok"] as? JsonPrimitive)?.booleanOrNull == true) { "Deletion was not confirmed. Retry to finish." }
            withContext(NonCancellable + Dispatchers.IO) {
                RunRecordingService.deleteAccount(context, old.id)
                clearLifts(context, old.id)
                clearActivityData(context, old.id)
                TrainingReminders.deleteAccount(context, old.id)
                clearPlanEdits(context, old.id)
                storage.delete("state_" + old.id)
                storage.delete("extra_" + old.id)
                storage.delete("login")
                TrainingReminders.refresh(context)
                active = null
                model.value = AppState(starting = false, message = "Account deleted.")
            }
        }
    }

    private suspend fun signOutIfCurrent(session: Login, expired: Boolean) {
        changes.withLock {
            if (active !== session || session.deletionKey != null) return
            if (!expired) withContext(Dispatchers.IO) {
                val prior = queuedRevocations()
                if (prior.none { it.text("jwt") == session.jwt }) storeRevocations(prior + session.encode())
            }
            active = null
            model.value = AppState(starting = true)
            withContext(NonCancellable + Dispatchers.IO) {
                RunRecordingService.suspendAccount(context, session.id)
                dismissLiftNotifications(context, session.id)
                storage.delete("login")
                storage.delete("state_" + session.id)
                TrainingReminders.refresh(context)
                try {
                    CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
                } catch (_: Exception) { /* Local app credential has already been removed. */ }
            }
            model.value = AppState(starting = false, message = if (expired) "Sign in again to continue." else null)
        }
        if (!expired) scope.launch { revokePending() }
    }

    private fun queuedRevocations(): List<JsonObject> =
        (storage.read("revocations")?.get("sessions") as? JsonArray).orEmpty().map { it.jsonObject }
    private fun storeRevocations(rows: List<JsonObject>) {
        if (rows.isEmpty()) storage.delete("revocations")
        else storage.write("revocations", buildJsonObject { put("sessions", JsonArray(rows)) })
    }

    private suspend fun revokePending() = revocations.withLock {
        // Wait for logout's pending receipt and local teardown to commit before a server acknowledgement.
        val rows = changes.withLock { withContext(Dispatchers.IO) { runCatching { queuedRevocations() }.getOrDefault(emptyList()) } }
        for (row in rows) {
            val jwt = row.text("jwt") ?: continue
            val id = row.text("id") ?: continue
            // A process may have died between recording the revocation and clearing the login.
            if (active?.jwt == jwt || model.value.starting) continue
            val done = try {
                WorkerHttp.send("POST", "/auth/logout", jwt, id, null)
                true
            } catch (e: ApiException) { e.status == 401 }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { false }
            if (done) changes.withLock { withContext(Dispatchers.IO) {
                storeRevocations(queuedRevocations().filterNot { it.text("jwt") == jwt })
            } }
        }
    }
}
