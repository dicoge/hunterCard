package com.holohunter.ocrgeometry

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.max

/**
 * HoloHunter v42 (Android automatic scan). On-device ML Kit text recognition that returns
 * every TEXT BLOCK together with its LINES and ELEMENTS and their boxes.
 *
 * Why: expo-ocr-kit (used for the normal OCR text) exports block boxes only. ML Kit may
 * group the printed card number with neighbouring text into one block on one frame and
 * leave it standalone on the next, so the block box jumps although the number has not
 * moved. The automatic scan must measure the number's own box (element, else line).
 *
 * Image preparation and coordinate space are the same as expo-ocr-kit 0.1.4 on Android
 * (power-of-two down-sampling to ≤ 2000 px, EXIF rotation passed to InputImage, boxes
 * scaled back to source pixels), so boxes stay comparable to the crop the app measures.
 * Local only: nothing is uploaded, nothing is written.
 */
class HoloHunterOcrGeometryModule : Module() {
  private data class Prepared(val image: InputImage, val scale: Int)

  companion object {
    private const val MAX_IMAGE_DIMENSION = 2000
  }

  override fun definition() = ModuleDefinition {
    Name("HoloHunterOcrGeometry")

    AsyncFunction("sampleArtwork") Coroutine { uri: String ->
      withContext(Dispatchers.IO) { sampleArtwork(uri) }
    }

    AsyncFunction("sampleArtworkDetailed") Coroutine { uri: String ->
      withContext(Dispatchers.IO) { sampleArtwork(uri, true) }
    }

    AsyncFunction("recognizeGeometry") Coroutine { uri: String ->
      recognizeGeometry(uri)
    }
  }

  /** Samples local files only; no network, app-private cache / content URI. */
  private fun sampleArtwork(uri: String, detailed: Boolean = false): Map<String, Any>? {
    val parsed = Uri.parse(uri)
    if (parsed.scheme != "file" && parsed.scheme != "content") return null
    val resolver = requireNotNull(appContext.reactContext).contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(parsed)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    val orient = resolver.openInputStream(parsed)?.use { stream ->
      ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    } ?: ExifInterface.ORIENTATION_NORMAL
    val degrees = when (orient) {
      ExifInterface.ORIENTATION_NORMAL, ExifInterface.ORIENTATION_UNDEFINED -> 0
      ExifInterface.ORIENTATION_ROTATE_90 -> 90
      ExifInterface.ORIENTATION_ROTATE_180 -> 180
      ExifInterface.ORIENTATION_ROTATE_270 -> 270
      else -> return null // mirrored / unsupported orientation
    }
    val swap = degrees == 90 || degrees == 270
    val ratio = if (swap) bounds.outHeight.toDouble() / bounds.outWidth else bounds.outWidth.toDouble() / bounds.outHeight
    if (ratio < 0.67 || ratio > 0.79) return null
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / sample > 480) sample *= 2
    val options = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val original = resolver.openInputStream(parsed)?.use { BitmapFactory.decodeStream(it, null, options) } ?: return null
    var upright: Bitmap = original
    var resized: Bitmap = original
    try {
      if (degrees != 0) upright = Bitmap.createBitmap(original, 0, 0, original.width, original.height,
        Matrix().apply { postRotate(degrees.toFloat()) }, true)
      if (upright.width < 24 || upright.height < 32) return null
      if (detailed) {
        // A single bounded, packed sample on a low-resolution miss. Do not
        // send a large boxed Int list across the JS bridge or retain the photo.
        val width = 300
        val height = 420
        resized = Bitmap.createScaledBitmap(upright, width, height, true)
        val argb = IntArray(width * height)
        resized.getPixels(argb, 0, width, 0, 0, width, height)
        val rgba = ByteArray(argb.size * 4)
        for (i in argb.indices) {
          val pixel = argb[i]
          val k = i * 4
          rgba[k] = (pixel shr 16).toByte()
          rgba[k + 1] = (pixel shr 8).toByte()
          rgba[k + 2] = pixel.toByte()
          rgba[k + 3] = (pixel ushr 24).toByte()
        }
        return mapOf("width" to width, "height" to height,
          "rgbaB64" to android.util.Base64.encodeToString(rgba, android.util.Base64.NO_WRAP))
      }
      resized = Bitmap.createScaledBitmap(upright, 72, 101, true)
      val argb = IntArray(72 * 101)
      resized.getPixels(argb, 0, 72, 0, 0, 72, 101)
      val rgba = ArrayList<Int>(argb.size * 4)
      for (pixel in argb) {
        rgba.add((pixel shr 16) and 255)
        rgba.add((pixel shr 8) and 255)
        rgba.add(pixel and 255)
        rgba.add((pixel ushr 24) and 255)
      }
      return mapOf("width" to 72, "height" to 101, "pixels" to rgba)
    } finally {
      if (resized !== upright && resized !== original) resized.recycle()
      if (upright !== original) upright.recycle()
      original.recycle()
    }
  }

  private suspend fun recognizeGeometry(uri: String): Map<String, Any> {
    val trimmed = uri.trim()
    require(trimmed.isNotEmpty()) { "Image URI must not be empty." }
    val context = requireNotNull(appContext.reactContext) { "React context is unavailable." }
    val imageUri = Uri.parse(trimmed)
    val prepared = withContext(Dispatchers.IO) { prepare(context.contentResolver, imageUri) }
    val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    return try {
      val result = recognizer.process(prepared.image).await()
      mapResult(result, prepared.scale)
    } finally {
      recognizer.close()
    }
  }

  private fun mapResult(result: Text, scale: Int): Map<String, Any> = mapOf(
    "text" to result.text,
    "blocks" to result.textBlocks.map { block ->
      mapOf(
        "text" to block.text,
        "boundingBox" to box(block.boundingBox, scale),
        "lines" to block.lines.map { line ->
          mapOf(
            "text" to line.text,
            "boundingBox" to box(line.boundingBox, scale),
            "elements" to line.elements.map { element ->
              mapOf("text" to element.text, "boundingBox" to box(element.boundingBox, scale))
            }
          )
        }
      )
    }
  )

  private fun prepare(resolver: ContentResolver, uri: Uri): Prepared {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth > 0 && bounds.outHeight > 0) {
      var sample = 1
      var w = bounds.outWidth
      var h = bounds.outHeight
      while (max(w, h) > MAX_IMAGE_DIMENSION) {
        w /= 2
        h /= 2
        sample *= 2
      }
      val options = BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      val bitmap = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
      if (bitmap != null) {
        return Prepared(InputImage.fromBitmap(bitmap, rotation(resolver, uri)), sample)
      }
    }
    return Prepared(InputImage.fromFilePath(requireNotNull(appContext.reactContext), uri), 1)
  }

  private fun rotation(resolver: ContentResolver, uri: Uri): Int =
    resolver.openInputStream(uri)?.use { stream ->
      when (ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
        ExifInterface.ORIENTATION_ROTATE_90 -> 90
        ExifInterface.ORIENTATION_ROTATE_180 -> 180
        ExifInterface.ORIENTATION_ROTATE_270 -> 270
        else -> 0
      }
    } ?: 0

  private fun box(rect: Rect?, scale: Int): Map<String, Int> =
    if (rect == null) {
      mapOf("x" to 0, "y" to 0, "width" to 0, "height" to 0)
    } else {
      mapOf(
        "x" to rect.left * scale,
        "y" to rect.top * scale,
        "width" to rect.width() * scale,
        "height" to rect.height() * scale
      )
    }

  private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { continuation ->
    addOnSuccessListener { continuation.resume(it) }
    addOnFailureListener { continuation.resumeWithException(it) }
    addOnCanceledListener { continuation.cancel() }
  }
}
