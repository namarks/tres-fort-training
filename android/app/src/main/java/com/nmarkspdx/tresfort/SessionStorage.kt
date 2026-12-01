package com.nmarkspdx.tresfort

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.json.*

/**
 * Pure AES-256-GCM string envelope bound to caller-supplied AAD.
 * Prefixed with `enc1:` so callers can transparently read legacy plaintext values
 * written before encryption was enabled while rejecting tampered or wrong-AAD ciphertext.
 */
internal object AesGcmEnvelope {
    const val PREFIX = "enc1:"

    fun seal(key: SecretKey, aad: String, plaintext: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        val encrypted = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        check(cipher.iv.size == 12)
        val combined = ByteArray(12 + encrypted.size)
        System.arraycopy(cipher.iv, 0, combined, 0, 12)
        System.arraycopy(encrypted, 0, combined, 12, encrypted.size)
        return PREFIX + Base64.getEncoder().encodeToString(combined)
    }

    fun open(key: SecretKey, aad: String, stored: String): String {
        if (!stored.startsWith(PREFIX)) return stored
        val bytes = Base64.getDecoder().decode(stored.substring(PREFIX.length))
        require(bytes.size > 12 + 16) { "Encrypted payload is malformed." }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(bytes, 12, bytes.size - 12).toString(Charsets.UTF_8)
    }
}

/** Atomic, encrypted, non-backed-up files and string sealing backed by AndroidKeyStore AES-GCM. */
internal class SessionStorage(context: Context) {
    // Widgets, foreground services and activities can open the same AtomicFile through different instances.
    private companion object { val lock = Any() }

    private val directory = File(context.noBackupFilesDir, "training")
    private val alias = "tresfort.training.v1"

    private fun key(): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build(),
            )
            generateKey()
        }
    }

    private fun file(name: String): AtomicFile {
        require(name.matches(Regex("[a-zA-Z0-9_-]{1,128}")))
        return AtomicFile(File(directory, name))
    }

    fun sealText(aad: String, plaintext: String): String = synchronized(lock) {
        AesGcmEnvelope.seal(key(), aad, plaintext)
    }

    fun openText(aad: String, stored: String): String = synchronized(lock) {
        AesGcmEnvelope.open(key(), aad, stored)
    }

    fun read(name: String): JsonObject? = synchronized(lock) {
        val bytes = try { file(name).readFully() } catch (_: FileNotFoundException) { return@synchronized null }
        require(bytes.size > 12 + 16)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
        val plain = cipher.doFinal(bytes, 12, bytes.size - 12)
        Json.parseToJsonElement(plain.toString(Charsets.UTF_8)).jsonObject
    }

    fun write(name: String, value: JsonObject) = synchronized(lock) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
        val encrypted = cipher.doFinal(value.toString().toByteArray(Charsets.UTF_8))
        check(cipher.iv.size == 12)
        val target = file(name)
        directory.mkdirs()
        val out = target.startWrite()
        try {
            out.write(cipher.iv)
            out.write(encrypted)
            target.finishWrite(out)
        } catch (e: Throwable) {
            target.failWrite(out)
            throw e
        }
    }

    fun delete(name: String) = synchronized(lock) { file(name).delete() }
}
