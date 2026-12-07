package com.holohunter.ocrgeometry

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Matrix
import android.graphics.Rect
import android.os.SystemClock
import android.util.Base64
import android.util.Size
import android.view.View
import android.view.ViewGroup
import androidx.camera.core.AspectRatio
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Continuous CameraX preview + on-device frame analysis for the automatic card scan.
 *
 *  - ONE field of view: Preview, ImageAnalysis and ImageCapture are bound as a
 *    UseCaseGroup with the PreviewView's ViewPort, so CameraX gives every analysed frame
 *    and every still a crop rect equal to what the preview shows (independent of each
 *    stream's own resolution / aspect fallback / sensor rotation). Frame events carry that
 *    crop rect, the buffer size and the rotation; the still is cropped to it and rotated
 *    upright, so the still IS the visible preview.
 *  - Frames (v44): STRATEGY_KEEP_ONLY_LATEST, at most one analysed frame per
 *    `analysisIntervalMs` and one delivery pending; analysis only while `active`. Each
 *    analysed frame is reduced to a small luminance grid of the visible frame
 *    (CardFrameLuma) — the card-region detector in JS finds the card in it; no text
 *    reader runs on preview frames any more (a card number is read only from the still). Every analysis is tagged
 *    with the JS `session` and a native `generation` taken when the frame STARTS; a result
 *    is delivered only if both are unchanged and analysis is still on — a completion from
 *    before a deactivate/reactivate (background, blur, a result on screen…) is dropped.
 *  - Stills: each takePicture is a pending record settled exactly once (success, failure
 *    or release); the ImageProxy is always closed; JPEG work runs on an IO executor that
 *    release() does not cancel, and a file written for a capture that was released / no
 *    longer wanted is deleted.
 *  - Layout (v43, user device: automatic scan showed no camera): React Native swallows
 *    requestLayout(), and CameraX adds the preview's SurfaceView/TextureView only AFTER
 *    binding — never laid out, it stays 0×0 and the preview is black. This view lays the
 *    PreviewView and its children out itself (as expo-camera's view does) and lets
 *    Android layout run on requestLayout. "Ready" means the preview is STREAMING, not
 *    merely that the camera device opened.
 *  - Lifecycle: bound to the Activity; release() on view destroy rejects pending
 *    captures, stops analysis, unbinds, closes ML Kit and the executors. No events after.
 */
@SuppressLint("ViewConstructor")
class HoloHunterCardScannerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  companion object {
    const val DEFAULT_INTERVAL_MS = 700
    private const val MIN_INTERVAL_MS = 250
    private const val MAX_INTERVAL_MS = 5000
    /** Long edge cap of the delivered still (keeps the base64 fallback under the 2.5 MB upload limit). */
    const val STILL_MAX_LONG_EDGE = 3072
    /** Longest wait for focus + metering before the still is taken anyway. */
    const val FOCUS_WAIT_MS = 1200L
  }

  /** One still capture in flight; settled exactly once. */
  private class PendingCapture(private val promise: Promise) {
    private val settled = AtomicBoolean(false)
    @Volatile var file: File? = null
    val isSettled: Boolean get() = settled.get()
    fun resolve(value: Any): Boolean {
      if (!settled.compareAndSet(false, true)) return false
      promise.resolve(value)
      return true
    }
    fun reject(code: String, message: String, cause: Throwable?): Boolean {
      if (!settled.compareAndSet(false, true)) return false
      promise.reject(code, message, cause)
      return true
    }
  }

  private val onCameraReady by EventDispatcher()
  private val onMountError by EventDispatcher()
  private val onFrameText by EventDispatcher()

  private val previewView = PreviewView(context).apply {
    scaleType = PreviewView.ScaleType.FILL_CENTER
  }
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  private val pendingCaptures: MutableSet<PendingCapture> =
    Collections.newSetFromMap(ConcurrentHashMap<PendingCapture, Boolean>())

  private var cameraProvider: ProcessCameraProvider? = null
  private var camera: Camera? = null
  private var preview: Preview? = null
  private var imageCapture: ImageCapture? = null
  private var imageAnalysis: ImageAnalysis? = null

  @Volatile private var analysisActive = false
  @Volatile private var session = 0
  @Volatile private var generation = 0
  @Volatile private var intervalMs = DEFAULT_INTERVAL_MS.toLong()
  /** Vertical centre of the scan frame in the preview (0..1), where the still focuses. */
  @Volatile private var focusYRatio = 0.4f
  @Volatile private var lastAnalysedAt = 0L
  @Volatile private var inFlight = false
  @Volatile private var released = false
  // Terminal camera failure (start or later): latched until this view is replaced (JS retry
  // remounts it). No ready, frame or still after it.
  @Volatile private var failed = false
  private var torchOn = false
  private var bindRequested = false
  private var bindStarted = false
  private var readySent = false
  private var errorSent = false
  private var frameSeq = 0

  // requestLayout() from the preview surface re-runs measure + layout here (ExpoView posts it).
  override val shouldUseAndroidLayout: Boolean = true

  init {
    previewView.setOnHierarchyChangeListener(object : ViewGroup.OnHierarchyChangeListener {
      override fun onChildViewAdded(parent: View?, child: View?) = layoutPreview()
      override fun onChildViewRemoved(parent: View?, child: View?) = Unit
    })
    addView(previewView, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  /** Measure + lay out the PreviewView (and the surface CameraX put in it) to this view's size. */
  private fun layoutPreview() {
    val w = width
    val h = height
    if (w <= 0 || h <= 0) return
    previewView.measure(
      View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY)
    )
    previewView.layout(0, 0, w, h)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    measureChild(previewView, widthMeasureSpec, heightMeasureSpec)
    setMeasuredDimension(
      android.view.ViewGroup.resolveSize(previewView.measuredWidth, widthMeasureSpec),
      android.view.ViewGroup.resolveSize(previewView.measuredHeight, heightMeasureSpec)
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    layoutPreview()
    // The ViewPort needs the laid-out PreviewView size.
    if (bindRequested && !bindStarted && right - left > 0 && bottom - top > 0) {
      previewView.post { startBind() }
    }
  }

  fun setAnalysisActive(active: Boolean) {
    val next = active && !released && !failed
    if (next != analysisActive) {
      generation += 1          // anything started under the previous state is void
      lastAnalysedAt = 0L
    }
    analysisActive = next
  }

  fun setSession(value: Int) {
    if (value != session) {
      session = value
      generation += 1
    }
  }

  fun setAnalysisInterval(ms: Int) {
    intervalMs = ms.coerceIn(MIN_INTERVAL_MS, MAX_INTERVAL_MS).toLong()
  }

  fun setFocusYRatio(ratio: Double?) {
    focusYRatio = (ratio ?: 0.4).toFloat().coerceIn(0.1f, 0.9f)
  }

  fun setTorch(on: Boolean) {
    torchOn = on
    camera?.cameraControl?.enableTorch(on)
  }

  fun ensureCamera() {
    if (bindRequested || released) return
    bindRequested = true
    if (previewView.width > 0 && previewView.height > 0) startBind()
  }

  private fun startBind() {
    if (bindStarted || released) return
    bindStarted = true
    scope.launch {
      try {
        val owner = appContext.currentActivity as? LifecycleOwner
          ?: throw IllegalStateException("No lifecycle owner for the camera")
        val viewPort = previewView.viewPort
          ?: throw IllegalStateException("The preview has no view port yet")
        val provider = ProcessCameraProvider.awaitInstance(context)
        if (released) return@launch
        val fourByThree = ResolutionSelector.Builder()
          .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
          .build()
        val previewUseCase = Preview.Builder()
          .setResolutionSelector(fourByThree)
          .build()
          .also { it.surfaceProvider = previewView.surfaceProvider }
        val captureUseCase = ImageCapture.Builder()
          .setResolutionSelector(
            ResolutionSelector.Builder()
              .setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY)
              // 2026-12-05 (v52 user report: recognition worse than a manual photo): the
              // still was 1600×1200 MINIMIZE_LATENCY, cropped to the tall view port — the
              // card in the scan frame was ~640 px wide and its printed number ~18 px tall.
              // The still now uses a large 4:3 output (≤ ~12 MP) and the quality mode;
              // writeVisibleUpright caps the long edge at STILL_MAX_LONG_EDGE.
              // Review 2026-12-05 (P1): the largest 4:3 output up to ~12 MP (4032×3024) —
              // 50–200 MP sensors are not asked for their full-size JPEG.
              .setResolutionStrategy(ResolutionStrategy(Size(4032, 3024), ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER))
              .build()
          )
          .setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY)
          .setFlashMode(ImageCapture.FLASH_MODE_OFF)
          .build()
        val analysisUseCase = ImageAnalysis.Builder()
          .setResolutionSelector(
            ResolutionSelector.Builder()
              .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO))
              .setResolutionStrategy(ResolutionStrategy(Size(1280, 960), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
              .build()
          )
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .build()
        analysisUseCase.setAnalyzer(analysisExecutor) { proxy -> analyze(proxy) }
        val group = UseCaseGroup.Builder()
          .setViewPort(viewPort)
          .addUseCase(previewUseCase)
          .addUseCase(captureUseCase)
          .addUseCase(analysisUseCase)
          .build()

        provider.unbindAll()
        val bound = provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, group)
        cameraProvider = provider
        camera = bound
        preview = previewUseCase
        imageCapture = captureUseCase
        imageAnalysis = analysisUseCase
        bound.cameraControl.enableTorch(torchOn)
        layoutPreview()
        // Ready = frames are on screen. An opened camera with a preview that never streams
        // is NOT ready (the screen's startup watchdog then offers retry / manual camera).
        previewView.previewStreamState.observe(owner) { state ->
          if (state == PreviewView.StreamState.STREAMING && !readySent && !released && !failed) {
            readySent = true
            onCameraReady(mapOf<String, Any>())
          }
        }
        // CameraX retries recoverable errors itself; a critical one (camera disabled, fatal
        // device error…) is terminal for this view — before OR after the preview streamed
        // (CR c5acd45: a failure after ready must not leave a black, "ready" screen).
        bound.cameraInfo.cameraState.observe(owner) { state ->
          val error = state.error
          if (error != null && error.type == CameraState.ErrorType.CRITICAL) fail("Camera error ${error.code}")
        }
      } catch (e: Exception) {
        fail(e.message ?: "Camera could not be started")
      }
    }
  }

  /** Terminal failure, reported once: analysis stops, work in flight is void, pending stills
   *  are rejected; nothing is ready / delivered / captured until a new view. */
  private fun fail(message: String) {
    if (released || errorSent) return
    errorSent = true
    failed = true
    analysisActive = false
    generation += 1
    for (pending in pendingCaptures.toList()) {
      pending.reject("E_CAMERA_FAILED", "The camera stopped", null)
    }
    onMountError(mapOf("message" to message))
  }

  private fun analyze(proxy: ImageProxy) {
    val now = SystemClock.elapsedRealtime()
    if (released || failed || !analysisActive || inFlight || now - lastAnalysedAt < intervalMs) {
      proxy.close()
      return
    }
    lastAnalysedAt = now
    // Ownership of this analysis: the state it STARTED in.
    val startSession = session
    val startGeneration = generation
    val rotation = proxy.imageInfo.rotationDegrees
    val bufferWidth = proxy.width
    val bufferHeight = proxy.height
    val crop = Rect(proxy.cropRect)
    val width = if (rotation % 180 == 0) bufferWidth else bufferHeight
    val height = if (rotation % 180 == 0) bufferHeight else bufferWidth
    val seq = ++frameSeq
    val grid: CardFrameLuma.Grid
    try {
      val plane = proxy.planes[0]
      grid = CardFrameLuma.sample(plane.buffer, plane.rowStride, plane.pixelStride, crop, rotation)
    } catch (e: Exception) {
      return
    } finally {
      proxy.close()
    }
    inFlight = true
    ContextCompat.getMainExecutor(context).execute {
      inFlight = false
      if (!released && !failed && analysisActive && startSession == session && startGeneration == generation) {
        onFrameText(
          mapOf(
            "seq" to seq,
            "session" to startSession,
            "width" to width,
            "height" to height,
            "rotation" to rotation,
            "bufferWidth" to bufferWidth,
            "bufferHeight" to bufferHeight,
            "cropRect" to mapOf("x" to crop.left, "y" to crop.top, "width" to crop.width(), "height" to crop.height()),
            "luma" to mapOf("width" to grid.width, "height" to grid.height, "data" to grid.data.toList())
          )
        )
      }
    }
  }

  fun takePicture(quality: Double, base64: Boolean, promise: Promise) {
    val capture = imageCapture
    val pending = PendingCapture(promise)
    if (released || failed || capture == null) {
      pending.reject("E_CAMERA_NOT_READY", "The camera is not ready", null)
      return
    }
    pendingCaptures.add(pending)
    // 2026-12-05: focus and expose on the scan frame centre before the still (bounded wait;
    // a camera without focus control, a failure or the timeout just takes the still).
    val shoot = AtomicBoolean(false)
    val fire = { if (shoot.compareAndSet(false, true)) shootStill(capture, pending, quality, base64) }
    try {
      val control = camera?.cameraControl
      val point = previewView.meteringPointFactory.createPoint(previewView.width * 0.5f, previewView.height * focusYRatio)
      if (control == null || previewView.width <= 0 || previewView.height <= 0) {
        fire()
      } else {
        val action = FocusMeteringAction.Builder(point, FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE)
          .setAutoCancelDuration(3, java.util.concurrent.TimeUnit.SECONDS)
          .build()
        val future = control.startFocusAndMetering(action)
        future.addListener({ fire() }, ContextCompat.getMainExecutor(context))
        previewView.postDelayed({ fire() }, FOCUS_WAIT_MS)
      }
    } catch (e: Exception) {
      fire()
    }
  }

  private fun shootStill(capture: ImageCapture, pending: PendingCapture, quality: Double, base64: Boolean) {
    if (released || pending.isSettled) {
      pendingCaptures.remove(pending)
      return
    }
    capture.takePicture(ContextCompat.getMainExecutor(context), object : ImageCapture.OnImageCapturedCallback() {
      override fun onCaptureSuccess(image: ImageProxy) {
        var bytes: ByteArray? = null
        var rotation = 0
        var crop: Rect? = null
        var copyFailure: Throwable? = null
        try {
          if (!released && !pending.isSettled) {
            val buffer = image.planes[0].buffer
            bytes = ByteArray(buffer.remaining()).also { buffer.get(it) }
            rotation = image.imageInfo.rotationDegrees
            crop = Rect(image.cropRect)
          }
        } catch (e: Throwable) {
          // Review 2026-12-05 (P1): copying a high-resolution JPEG can throw OutOfMemoryError
          // here, on the main thread, before process(); it must settle the capture, not crash.
          bytes = null
          copyFailure = e
        } finally {
          image.close()
        }
        val data = bytes
        val visible = crop
        val failure = copyFailure
        if (failure != null) {
          pending.reject("E_CAPTURE_FAILED", failure.message ?: "Capture failed", failure)
          pendingCaptures.remove(pending)
          return
        }
        if (data == null || visible == null) {
          pending.reject("E_CAMERA_RELEASED", "The camera was closed", null)
          pendingCaptures.remove(pending)
          return
        }
        try {
          ioExecutor.execute { process(pending, data, rotation, visible, quality, base64) }
        } catch (e: RejectedExecutionException) {
          pending.reject("E_CAMERA_RELEASED", "The camera was closed", e)
          pendingCaptures.remove(pending)
        }
      }

      override fun onError(exception: ImageCaptureException) {
        pending.reject("E_CAPTURE_FAILED", exception.message ?: "Capture failed", exception)
        pendingCaptures.remove(pending)
      }
    })
  }

  private fun process(pending: PendingCapture, jpeg: ByteArray, rotation: Int, crop: Rect, quality: Double, base64: Boolean) {
    try {
      if (released || pending.isSettled) return
      val result = writeVisibleUpright(pending, jpeg, rotation, crop, quality, base64)
      if (!pending.resolve(result)) pending.file?.delete()      // released meanwhile: no orphan file
    } catch (e: Throwable) {
      // Throwable (review 2026-12-05): an OutOfMemoryError must settle the capture too.
      pending.file?.delete()
      pending.reject("E_CAPTURE_FAILED", e.message ?: "Capture failed", e)
    } finally {
      pendingCaptures.remove(pending)
    }
  }

  /** Crop the still to the shared view-port rect (buffer coordinates), then rotate upright. */
  private fun writeVisibleUpright(pending: PendingCapture, jpeg: ByteArray, rotation: Int, crop: Rect, quality: Double, base64: Boolean): Map<String, Any> {
    // 2026-12-05 (review): never decode the full high-resolution JPEG. Only the view-port
    // region is decoded, subsampled by a power of two so it stays near STILL_MAX_LONG_EDGE
    // (a 12 MP still decodes ~30 MB, a 108 MP one is subsampled ×4), then scaled + rotated.
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IllegalStateException("Could not decode the captured image")
    val left = crop.left.coerceIn(0, bounds.outWidth - 1)
    val top = crop.top.coerceIn(0, bounds.outHeight - 1)
    val cw = crop.width().coerceIn(1, bounds.outWidth - left)
    val ch = crop.height().coerceIn(1, bounds.outHeight - top)
    var sample = 1
    while (maxOf(cw, ch) / (sample * 2) >= STILL_MAX_LONG_EDGE) sample *= 2
    if (maxOf(cw, ch) / sample > STILL_MAX_LONG_EDGE * 3 / 2) sample *= 2
    @Suppress("DEPRECATION")
    val regionDecoder = BitmapRegionDecoder.newInstance(jpeg, 0, jpeg.size, false)
      ?: throw IllegalStateException("Could not decode the captured image")
    val decoded = try {
      regionDecoder.decodeRegion(Rect(left, top, left + cw, top + ch), BitmapFactory.Options().apply { inSampleSize = sample })
        ?: throw IllegalStateException("Could not decode the captured image")
    } finally {
      regionDecoder.recycle()
    }
    val longEdge = maxOf(decoded.width, decoded.height)
    val scale = if (longEdge > STILL_MAX_LONG_EDGE) STILL_MAX_LONG_EDGE.toFloat() / longEdge else 1f
    val matrix = Matrix().apply {
      if (scale < 1f) postScale(scale, scale)
      if (rotation != 0) postRotate(rotation.toFloat())
    }
    var visible: Bitmap? = null
    try {
      val upright = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
      visible = upright
      val out = ByteArrayOutputStream()
      upright.compress(Bitmap.CompressFormat.JPEG, (quality * 100).toInt().coerceIn(1, 100), out)
      val data = out.toByteArray()
      val dir = File(context.cacheDir, "HoloHunterScan").apply { mkdirs() }
      val file = File(dir, "${UUID.randomUUID()}.jpg")
      pending.file = file
      FileOutputStream(file).use { it.write(data) }
      val result = mutableMapOf<String, Any>(
        "uri" to "file://${file.absolutePath}",
        "width" to upright.width,
        "height" to upright.height
      )
      if (base64) result["base64"] = Base64.encodeToString(data, Base64.NO_WRAP)
      return result
    } finally {
      // Review 2026-12-05: large bitmaps are released on every path, not left to the GC.
      if (visible != null && visible !== decoded) visible.recycle()
      decoded.recycle()
    }
  }

  fun release() {
    if (released) return
    released = true
    analysisActive = false
    generation += 1
    for (pending in pendingCaptures.toList()) {
      pending.reject("E_CAMERA_RELEASED", "The camera was closed", null)
    }
    imageAnalysis?.clearAnalyzer()
    val useCases = listOfNotNull(preview, imageCapture, imageAnalysis)
    if (useCases.isNotEmpty()) cameraProvider?.unbind(*useCases.toTypedArray())
    camera = null
    analysisExecutor.shutdown()
    ioExecutor.shutdown()           // queued JPEG work still runs and deletes its file
    scope.cancel()                  // binding only; no capture settlement depends on it
  }
}
