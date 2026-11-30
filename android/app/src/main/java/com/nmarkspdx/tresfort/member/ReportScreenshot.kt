package com.nmarkspdx.tresfort.member

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Read only the chosen image, bound decoded pixels, and strip file metadata. */
internal suspend fun reportScreenshot(resolver: ContentResolver, uri: Uri): ByteArray = withContext(Dispatchers.IO) {
    require(uri.scheme == ContentResolver.SCHEME_CONTENT)
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
        val longest = max(info.size.width, info.size.height)
        val scale = (1600.0 / longest).coerceAtMost(1.0)
        decoder.setTargetSize(max(1, (info.size.width * scale).toInt()), max(1, (info.size.height * scale).toInt()))
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    try {
        val bytes = ByteArrayOutputStream()
        for (quality in listOf(85, 65, 40, 20)) {
            bytes.reset()
            check(bitmap.compress(Bitmap.CompressFormat.JPEG, quality, bytes))
            if (bytes.size() in 1..1_000_000) return@withContext bytes.toByteArray()
        }
        error("Image too large")
    } finally { bitmap.recycle() }
}
