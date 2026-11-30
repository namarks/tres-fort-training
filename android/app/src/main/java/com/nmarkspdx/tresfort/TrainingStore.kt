package com.nmarkspdx.tresfort

import android.app.Activity
import android.content.Context
import android.util.Base64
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
    val fresh: Boolean = false,
    val unknownGoogle: Boolean = false,
    val message: String? = null,
)

internal fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

private class Login(val id: String, @Volatile var jwt: String) {
    fun encode() = buildJsonObject { put("id", id); put("jwt", jwt) }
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
    private val model = MutableStateFlow(AppState())
    val state = model.asStateFlow()
    @Volatile private var active: Login? = null

    init {
        scope.launch {
            try {
                changes.withLock {
                    val saved = withContext(Dispatchers.IO) { storage.read("login") }
                    if (saved == null) model.value = AppState(starting = false)
                    else install(login(saved.text("id"), saved.text("jwt")), persist = false)
                }
            } catch (_: Exception) {
                model.value = AppState(starting = false, message = "Sign in again to open your training.")
            }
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
        val access = MemberAccess(session.id, {
            if (active !== session) throw CancellationException("Session changed")
            session.jwt
        }, {
            scope.launch { signOutIfCurrent(session, expired = true) }
        })
        model.value = AppState(starting = false, access = access, snapshot = cached)
        scope.launch { tryRefresh(access) }
    }

    suspend fun signIn(activity: Activity, create: Boolean) {
        if (model.value.starting || active != null || model.value.busy || BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) return
        if (create && !model.value.unknownGoogle) return
        model.update { it.copy(busy = true, message = null) }
        try {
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
            val session = login(response["user"]?.jsonObject?.text("id"), response.text("jwt"))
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

    suspend fun tryRefresh(access: MemberAccess) {
        try { refresh(access) } catch (e: CancellationException) { throw e } catch (_: Exception) { /* banner set in refresh */ }
    }

    suspend fun refresh(access: MemberAccess) {
        val session = active ?: throw CancellationException("Signed out")
        pulls.withLock {
            if (model.value.access !== access || active !== session) throw CancellationException("Session changed")
            model.update { it.copy(busy = true, message = null) }
            try {
                renewIfNeeded(session, access)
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
                    if (active !== session) throw CancellationException("Session changed")
                    withContext(Dispatchers.IO) { storage.write("state_" + session.id, snapshot.encode()) }
                    model.update { it.copy(snapshot = snapshot, fresh = true, busy = false, message = null) }
                }
            } catch (e: Exception) {
                if (model.value.access === access) model.update {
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
            if (active !== session) throw CancellationException("Session changed")
            withContext(Dispatchers.IO) { storage.write("login", Login(session.id, renewed).encode()) }
            session.jwt = renewed
        }
    }

    suspend fun signOut() { active?.let { signOutIfCurrent(it, expired = false) } }

    private suspend fun signOutIfCurrent(session: Login, expired: Boolean) {
        changes.withLock {
            if (active !== session) return
            active = null
            model.value = AppState(starting = true)
            withContext(NonCancellable + Dispatchers.IO) {
                storage.delete("login")
                storage.delete("state_" + session.id)
                try {
                    CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
                } catch (_: Exception) { /* Local app credential has already been removed. */ }
            }
            model.value = AppState(starting = false, message = if (expired) "Sign in again to continue." else null)
        }
        if (!expired) scope.launch {
            runCatching { WorkerHttp.send("POST", "/auth/logout", session.jwt, session.id, null, null) }
        }
    }
}
