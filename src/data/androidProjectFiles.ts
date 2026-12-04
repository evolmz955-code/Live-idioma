export interface AndroidProjectFile {
  path: string;
  label: string;
  language: 'kotlin' | 'xml' | 'markdown';
  description: string;
  content: string;
}

export const ANDROID_PROJECT_FILES: AndroidProjectFile[] = [
  {
    path: 'app/src/main/java/com/floatinglingua/app/FloatingTranslatorService.kt',
    label: 'FloatingTranslatorService.kt',
    language: 'kotlin',
    description:
      'سرویس پس‌زمینه (Foreground Service) + مدیریت WindowManager برای نمایش حباب و پنجره شناور شیشه‌ای روی اینستاگرام و یوتیوب',
    content: `package com.floatinglingua.app

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.PixelFormat
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.WebSocket
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Foreground Service که با استفاده از WindowManager پنجره شناور مترجم را
 * روی تمام اپلیکیشن‌ها (Instagram, YouTube, TikTok و ...) نمایش می‌دهد.
 */
class FloatingTranslatorService : Service() {

    companion object {
        const val CHANNEL_ID = "live_idioma_foreground"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "com.liveidioma.ACTION_START"
        const val ACTION_TOGGLE_PAUSE = "com.liveidioma.ACTION_TOGGLE_PAUSE"
        const val ACTION_REFRESH_PREFS = "com.liveidioma.ACTION_REFRESH_PREFS"
        const val ACTION_STOP = "com.liveidioma.ACTION_STOP"
        const val EXTRA_RESULT_CODE = "extra_result_code"
        const val EXTRA_RESULT_DATA = "extra_result_data"
        @Volatile
        var isRunning = false
    }

    private lateinit var windowManager: WindowManager
    private lateinit var overlayView: View
    private lateinit var layoutParams: WindowManager.LayoutParams

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var producerJob: Job? = null
    private var consumerJob: Job? = null
    @Volatile
    private var liveWebSocket: WebSocket? = null
    private var mediaProjection: MediaProjection? = null
    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            closeLiveSocket()
            producerJob?.cancel()
            consumerJob?.cancel()
            mediaProjection = null
        }
    }

    private lateinit var bubbleView: View
    private lateinit var panelView: View
    private lateinit var captionScroll: ScrollView
    private lateinit var tvSpanish: TextView
    private lateinit var tvPersian: TextView
    private lateinit var tvDetectedLang: TextView

    private lateinit var geminiClient: GeminiTranslatorClient
    private lateinit var ttsSpeaker: TtsSpeaker
    private lateinit var repository: TranscriptRepository

    private val spanishHistory = mutableListOf<String>()
    private val persianHistory = mutableListOf<String>()
    private var latestSpanish = ""
    private var latestPersian = ""
    private var lastDetectedLanguage = "در حال گوش دادن..."
    private var isCollapsedToBubble = false
    @Volatile
    private var isTranslationPaused = false
    @Volatile
    private var activeAudioSourceMode = "playback"
    @Volatile
    private var lastContextLine = ""
    @Volatile
    private var clearEpoch = 0L

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val prefs = getSharedPreferences("live_idioma_prefs", MODE_PRIVATE)
        activeAudioSourceMode = prefs.getString("audioSourceMode", "playback") ?: "playback"
        geminiClient = GeminiTranslatorClient(BuildConfig.GEMINI_API_KEY) {
            prefs.getString("backendUrl", BuildConfig.BACKEND_URL) ?: BuildConfig.BACKEND_URL
        }
        ttsSpeaker = TtsSpeaker(this)
        repository = TranscriptRepository(this)

        createNotificationChannel()
        initFloatingWindow()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_TOGGLE_PAUSE) {
            toggleTranslationPause()
            return START_STICKY
        }
        if (intent?.action == ACTION_REFRESH_PREFS) {
            val prefs = getSharedPreferences("live_idioma_prefs", MODE_PRIVATE)
            val savedColor = prefs.getString("bgColor", "#090B10") ?: "#090B10"
            val savedOpacity = prefs.getInt("opacity", 82)
            val savedRate = prefs.getFloat("speechRate", 0.85f)
            val widthDp = prefs.getInt("windowWidthDp", 320)
            val captionHeightDp = prefs.getInt("captionHeightDp", 155)
            val nextSourceMode = prefs.getString("audioSourceMode", "playback") ?: "playback"
            val sourceChanged = nextSourceMode != activeAudioSourceMode
            activeAudioSourceMode = nextSourceMode
            applyWindowAppearance(savedColor, savedOpacity)
            applyWindowSize(widthDp, captionHeightDp)
            ttsSpeaker.setRate(savedRate)
            if (::overlayView.isInitialized && overlayView.isAttachedToWindow) {
                windowManager.updateViewLayout(overlayView, layoutParams)
            }
            if (sourceChanged) {
                if (activeAudioSourceMode == "mic" || mediaProjection != null) {
                    startLiveAudioTranslationLoop()
                } else {
                    tvDetectedLang.text = "برای ضبط صدای داخلی، پنجره را ببندید و دوباره باز کنید"
                }
            }
            return START_STICKY
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }
        val hasProjectionToken = (resultCode == Activity.RESULT_OK && resultData != null)
        val hasMicPerm = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        val notification = buildForegroundNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val fgType = when {
                hasProjectionToken && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasMicPerm ->
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                hasProjectionToken ->
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasMicPerm ->
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                else -> 0
            }
            if (fgType != 0) {
                startForeground(NOTIFICATION_ID, notification, fgType)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        if (hasProjectionToken && resultData != null) {
            mediaProjection?.let { oldProj ->
                try {
                    oldProj.unregisterCallback(projectionCallback)
                    oldProj.stop()
                } catch (_: Exception) {
                }
            }
            val projectionManager =
                getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = projectionManager.getMediaProjection(resultCode, resultData)
            projection?.registerCallback(projectionCallback, Handler(Looper.getMainLooper()))
            mediaProjection = projection
            startLiveAudioTranslationLoop()
        } else if (activeAudioSourceMode == "mic") {
            if (hasMicPerm) {
                startLiveAudioTranslationLoop()
            } else {
                tvDetectedLang.text = "مجوز میکروفون لازم است — از تنظیمات گوشی فعال کنید"
            }
        }

        return START_STICKY
    }

    private fun initFloatingWindow() {
        val inflater = LayoutInflater.from(this)
        overlayView = inflater.inflate(R.layout.floating_overlay_window, null)

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        layoutParams = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.LEFT
            x = 24
            y = 220
        }

        bubbleView = overlayView.findViewById(R.id.floating_bubble)
        panelView = overlayView.findViewById(R.id.floating_panel)
        captionScroll = overlayView.findViewById(R.id.caption_scroll)
        tvSpanish = overlayView.findViewById(R.id.tv_spanish_caption)
        tvPersian = overlayView.findViewById(R.id.tv_persian_caption)
        tvDetectedLang = overlayView.findViewById(R.id.tv_detected_lang)

        val dragHandle = overlayView.findViewById<LinearLayout>(R.id.drag_handle)
        val resizeHandle = overlayView.findViewById<View>(R.id.resize_handle)
        attachDragTouchListener(dragHandle)
        attachDragTouchListener(bubbleView)
        attachResizeTouchListener(resizeHandle)

        val prefs = getSharedPreferences("live_idioma_prefs", MODE_PRIVATE)
        val savedColor = prefs.getString("bgColor", "#090B10") ?: "#090B10"
        val savedOpacity = prefs.getInt("opacity", 82)
        val savedRate = prefs.getFloat("speechRate", 0.85f)
        val widthDp = prefs.getInt("windowWidthDp", 320)
        val captionHeightDp = prefs.getInt("captionHeightDp", 155)
        applyWindowAppearance(savedColor, savedOpacity)
        applyWindowSize(widthDp, captionHeightDp)
        ttsSpeaker.setRate(savedRate)

        bubbleView.setOnClickListener {
            toggleCollapse(false)
        }

        overlayView.findViewById<ImageButton>(R.id.btn_minimize).setOnClickListener {
            toggleCollapse(true)
        }

        overlayView.findViewById<ImageButton>(R.id.btn_close).setOnClickListener {
            stopSelf()
        }

        overlayView.findViewById<ImageButton>(R.id.btn_pause_translate).setOnClickListener {
            toggleTranslationPause()
        }

        overlayView.findViewById<ImageButton>(R.id.btn_clear_text).setOnClickListener {
            clearCaptions()
        }

        overlayView.findViewById<ImageButton>(R.id.btn_copy).setOnClickListener {
            copyCurrentTranscript()
        }

        overlayView.findViewById<ImageButton>(R.id.btn_save).setOnClickListener {
            saveCurrentTranscript()
        }

        overlayView.findViewById<ImageButton>(R.id.btn_speak_es).setOnClickListener {
            if (latestSpanish.isNotBlank()) {
                ttsSpeaker.speakSpanish(latestSpanish)
            }
        }

        windowManager.addView(overlayView, layoutParams)
    }

    private fun closeLiveSocket() {
        val ws = liveWebSocket
        liveWebSocket = null
        try {
            ws?.close(1000, "closed")
        } catch (_: Exception) {
        }
    }

    private fun clearCaptions() {
        clearEpoch++
        spanishHistory.clear()
        persianHistory.clear()
        latestSpanish = ""
        latestPersian = ""
        lastContextLine = ""
        tvSpanish.text = ""
        tvPersian.text = ""
        tvDetectedLang.text = "متن پاک شد • در حال گوش دادن..."
        try {
            liveWebSocket?.send("""{"type":"clear"}""")
        } catch (_: Exception) {
        }
        Toast.makeText(this, "متن‌های پنجره پاک شد", Toast.LENGTH_SHORT).show()
    }

    private fun toggleTranslationPause() {
        isTranslationPaused = !isTranslationPaused
        val btnPause = overlayView.findViewById<ImageButton>(R.id.btn_pause_translate)
        if (isTranslationPaused) {
            btnPause.setImageResource(R.drawable.ic_simple_play)
            tvDetectedLang.text = "ترجمه متوقف شد (Pause)"
        } else {
            btnPause.setImageResource(R.drawable.ic_simple_pause)
            tvDetectedLang.text = lastDetectedLanguage
        }
        try {
            val payload = JSONObject().apply {
                put("type", "pause")
                put("paused", isTranslationPaused)
            }.toString()
            liveWebSocket?.send(payload)
        } catch (_: Exception) {
        }
    }

    private fun attachDragTouchListener(target: View) {
        var initialX = 0
        var initialY = 0
        var initialTouchX = 0f
        var initialTouchY = 0f
        var moved = false

        target.setOnTouchListener { view, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = layoutParams.x
                    initialY = layoutParams.y
                    initialTouchX = event.rawX
                    initialTouchY = event.rawY
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - initialTouchX).toInt()
                    val dy = (event.rawY - initialTouchY).toInt()
                    if (kotlin.math.abs(dx) > 6 || kotlin.math.abs(dy) > 6) {
                        moved = true
                        layoutParams.x = initialX + dx
                        layoutParams.y = initialY + dy
                        windowManager.updateViewLayout(overlayView, layoutParams)
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        view.performClick()
                    }
                    true
                }
                else -> false
            }
        }
    }

    private fun attachResizeTouchListener(resizeHandle: View) {
        var initialWidthPx = 0
        var initialScrollHeightPx = 0
        var initialTouchX = 0f
        var initialTouchY = 0f

        resizeHandle.setOnTouchListener { view, event ->
            val density = resources.displayMetrics.density
            val screenWidthPx = resources.displayMetrics.widthPixels
            val minW = (248 * density).toInt()
            val maxW = (screenWidthPx - (20 * density).toInt()).coerceIn((320 * density).toInt(), (430 * density).toInt())
            val minH = (100 * density).toInt()
            val maxH = (340 * density).toInt()

            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    view.parent?.requestDisallowInterceptTouchEvent(true)
                    initialWidthPx = (if (panelView.width > 0) panelView.width else panelView.layoutParams.width).coerceIn(minW, maxW)
                    initialScrollHeightPx = (if (captionScroll.height > 0) captionScroll.height else captionScroll.layoutParams.height).coerceIn(minH, maxH)
                    initialTouchX = event.rawX
                    initialTouchY = event.rawY
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    // با Gravity.TOP | Gravity.LEFT و نوار LTR، دستگیره همیشه گوشه پایین-راست است: کشیدن به راست عرض را زیاد می‌کند
                    val dx = (event.rawX - initialTouchX).toInt()
                    val dy = (event.rawY - initialTouchY).toInt()
                    val newW = (initialWidthPx + dx).coerceIn(minW, maxW)
                    val newH = (initialScrollHeightPx + dy).coerceIn(minH, maxH)

                    val panelLp = panelView.layoutParams
                    panelLp.width = newW
                    panelView.layoutParams = panelLp
                    panelView.requestLayout()

                    val scrollLp = captionScroll.layoutParams
                    scrollLp.height = newH
                    captionScroll.layoutParams = scrollLp
                    captionScroll.requestLayout()

                    val maxAllowedX = (screenWidthPx - newW - (8 * density).toInt()).coerceAtLeast(0)
                    if (layoutParams.x > maxAllowedX) {
                        layoutParams.x = maxAllowedX
                    }
                    if (!isCollapsedToBubble) {
                        layoutParams.width = newW
                    }
                    layoutParams.height = WindowManager.LayoutParams.WRAP_CONTENT
                    overlayView.requestLayout()
                    windowManager.updateViewLayout(overlayView, layoutParams)
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    view.parent?.requestDisallowInterceptTouchEvent(false)
                    val widthDp = (panelView.layoutParams.width / density).toInt().coerceIn(248, 430)
                    val captionDp = (captionScroll.layoutParams.height / density).toInt().coerceIn(100, 340)
                    getSharedPreferences("live_idioma_prefs", MODE_PRIVATE)
                        .edit()
                        .putInt("windowWidthDp", widthDp)
                        .putInt("captionHeightDp", captionDp)
                        .apply()
                    true
                }
                else -> false
            }
        }
    }

    private fun applyWindowAppearance(colorHex: String, opacityPercent: Int) {
        val alpha = ((opacityPercent.coerceIn(25, 98) / 100f) * 255).toInt()
        val parsed = try {
            android.graphics.Color.parseColor(colorHex)
        } catch (_: Exception) {
            android.graphics.Color.parseColor("#090B10")
        }
        val tinted = android.graphics.Color.argb(
            alpha,
            android.graphics.Color.red(parsed),
            android.graphics.Color.green(parsed),
            android.graphics.Color.blue(parsed)
        )
        val drawable = android.graphics.drawable.GradientDrawable().apply {
            setColor(tinted)
            cornerRadius = 16f * resources.displayMetrics.density
            setStroke(2, 0x33FFFFFF)
        }
        panelView.background = drawable
    }

    private fun applyWindowSize(widthDp: Int, captionHeightDp: Int) {
        val density = resources.displayMetrics.density
        val maxDp = ((resources.displayMetrics.widthPixels / density) - 20f).toInt().coerceIn(320, 430)
        val targetWidthPx = (widthDp.coerceIn(248, maxDp) * density).toInt()
        val panelLp = panelView.layoutParams
        panelLp.width = targetWidthPx
        panelView.layoutParams = panelLp
        panelView.requestLayout()

        val scrollLp = captionScroll.layoutParams
        scrollLp.height = (captionHeightDp.coerceIn(100, 340) * density).toInt()
        captionScroll.layoutParams = scrollLp
        captionScroll.requestLayout()

        if (!isCollapsedToBubble) {
            layoutParams.width = targetWidthPx
        }
    }

    private fun toggleCollapse(collapse: Boolean) {
        isCollapsedToBubble = collapse
        bubbleView.visibility = if (collapse) View.VISIBLE else View.GONE
        panelView.visibility = if (collapse) View.GONE else View.VISIBLE
        layoutParams.width = if (collapse) {
            WindowManager.LayoutParams.WRAP_CONTENT
        } else {
            panelView.layoutParams.width.takeIf { it > 0 } ?: WindowManager.LayoutParams.WRAP_CONTENT
        }
        layoutParams.height = WindowManager.LayoutParams.WRAP_CONTENT
        windowManager.updateViewLayout(overlayView, layoutParams)
    }

    private fun appendCaptionToOverlay(
        caption: BilingualCaption,
        epochAtCapture: Long,
        captureHelper: AudioCaptureHelper
    ) {
        val newEs = caption.spanish.trim()
        val newFa = caption.persian.trim()
        if (newEs.isBlank() || newFa.isBlank() || isTranslationPaused || epochAtCapture != clearEpoch) return

        serviceScope.launch(Dispatchers.Main) {
            if (isTranslationPaused || epochAtCapture != clearEpoch) return@launch
            val normNew = newEs.lowercase()
                .replace(Regex("[^\\\\p{L}\\\\p{N}\\\\s]"), "")
                .replace(Regex("\\\\s+"), " ")
                .trim()
            val lastNorm = spanishHistory.lastOrNull()
                ?.lowercase()
                ?.replace(Regex("[^\\\\p{L}\\\\p{N}\\\\s]"), "")
                ?.replace(Regex("\\\\s+"), " ")
                ?.trim()
                ?: ""
            if (normNew.isEmpty() || normNew == lastNorm) return@launch

            val anchor = caption.heardText.ifBlank { newEs }
            lastContextLine = anchor.lines().lastOrNull()?.take(60) ?: anchor.take(60)

            spanishHistory.add(newEs)
            persianHistory.add(newFa)
            if (spanishHistory.size > 40) spanishHistory.removeAt(0)
            if (persianHistory.size > 40) persianHistory.removeAt(0)

            latestSpanish = spanishHistory.joinToString("\\n")
            latestPersian = persianHistory.joinToString("\\n")

            val visibleEs = spanishHistory.takeLast(10).joinToString("\\n")
            val visibleFa = persianHistory.takeLast(10).joinToString("\\n")
            val headphoneSuffix =
                if (captureHelper.isHeadphoneConnected() && activeAudioSourceMode != "mic") " • هدفون" else ""
            lastDetectedLanguage = caption.detectedLanguage + headphoneSuffix
            tvDetectedLang.text = lastDetectedLanguage
            tvSpanish.text = visibleEs
            tvPersian.text = visibleFa
            captionScroll.post {
                captionScroll.fullScroll(View.FOCUS_DOWN)
            }
        }
    }

    private fun startLiveAudioTranslationLoop() {
        val projection = mediaProjection
        if (activeAudioSourceMode != "mic" && projection == null) return

        val captureHelper = AudioCaptureHelper(this, projection)
        closeLiveSocket()
        producerJob?.cancel()
        consumerJob?.cancel()

        val initialLabel = when {
            activeAudioSourceMode == "mic" -> "حالت میکروفون فعال"
            captureHelper.isHeadphoneConnected() -> "هدفون متصل • ضبط داخلی"
            else -> "در حال گوش دادن زنده..."
        }
        lastDetectedLanguage = initialLabel
        if (!isTranslationPaused) {
            tvDetectedLang.text = initialLabel
        }

        if (geminiClient.hasBackendUrl()) {
            consumerJob = serviceScope.launch(Dispatchers.IO) {
                val shouldFallBackToRest = runWebSocketLiveLoop(captureHelper, initialLabel)
                if (isActive && shouldFallBackToRest && (activeAudioSourceMode == "mic" || mediaProjection != null)) {
                    startAdaptiveRestLoop(captureHelper)
                }
            }
        } else {
            startAdaptiveRestLoop(captureHelper)
        }
    }

    private suspend fun runWebSocketLiveLoop(
        captureHelper: AudioCaptureHelper,
        initialLabel: String
    ): Boolean {
        val wsSessionActive = AtomicBoolean(true)
        var everConnected = false
        var reconnectAttempts = 0

        while (coroutineScopeIsActive() && (activeAudioSourceMode == "mic" || mediaProjection != null)) {
            val wsReady = AtomicBoolean(false)
            val wsClosed = AtomicBoolean(false)
            val failedBeforeReady = AtomicBoolean(false)
            val openTimeMs = System.currentTimeMillis()

            val socket = geminiClient.openLiveTranslateSocket(object : GeminiTranslatorClient.LiveStreamListener {
                override fun onReady() {
                    wsReady.set(true)
                    everConnected = true
                    reconnectAttempts = 0
                    if (isTranslationPaused) {
                        try {
                            liveWebSocket?.send("""{"type":"pause","paused":true}""")
                        } catch (_: Exception) {
                        }
                    } else {
                        serviceScope.launch(Dispatchers.Main) {
                            lastDetectedLanguage = "\$initialLabel ⚡"
                            tvDetectedLang.text = lastDetectedLanguage
                        }
                    }
                }

                override fun onInterim(text: String) {
                    if (isTranslationPaused) return
                    val clean = text.trim()
                    if (clean.isEmpty()) return
                    val snippet = if (clean.length > 52) "…" + clean.takeLast(50) else clean
                    serviceScope.launch(Dispatchers.Main) {
                        if (!isTranslationPaused) {
                            tvDetectedLang.text = "شنوایی زنده: \$snippet"
                        }
                    }
                }

                override fun onCaption(caption: BilingualCaption) {
                    appendCaptionToOverlay(caption, clearEpoch, captureHelper)
                }

                override fun onError(message: String) {
                    if (!wsReady.get()) {
                        failedBeforeReady.set(true)
                    } else {
                        serviceScope.launch(Dispatchers.Main) {
                            tvDetectedLang.text = message
                        }
                    }
                }

                override fun onClosed(isError: Boolean) {
                    if (!wsReady.get()) {
                        failedBeforeReady.set(true)
                    }
                    wsClosed.set(true)
                }
            })

            if (socket == null) {
                return true
            }
            liveWebSocket = socket

            // صبر کوتاه برای آماده شدن WebSocket (حداکثر ۳ ثانیه)
            while (!wsReady.get() && !wsClosed.get() && (System.currentTimeMillis() - openTimeMs) < 3200L) {
                delay(40L)
            }

            if (!wsReady.get()) {
                closeLiveSocket()
                if (!everConnected || failedBeforeReady.get()) {
                    // اگر سرور هنوز قدیمی است یا پورت WebSocket باز نیست، به حالت REST امن سوییچ کن
                    return true
                }
                reconnectAttempts++
                if (reconnectAttempts >= 3) return true
                delay(1200L)
                continue
            }

            wsSessionActive.set(true)
            producerJob?.cancel()
            producerJob = serviceScope.launch(Dispatchers.IO) {
                var digitalSilenceCount = 0
                var trailingSilenceBudget = 0
                var lastPingAt = System.currentTimeMillis()
                val useMic = activeAudioSourceMode == "mic"

                captureHelper.streamRawPcm16Frames(
                    frameDurationMs = 160L,
                    useMic = useMic,
                    shouldContinue = {
                        isActive && wsSessionActive.get() && !wsClosed.get() &&
                            ((useMic && activeAudioSourceMode == "mic") || (!useMic && activeAudioSourceMode != "mic"))
                    },
                    isPaused = { isTranslationPaused },
                    onFrame = { pcm16k, isActiveSpeech, isDigitalSilence ->
                        if (isTranslationPaused || wsClosed.get()) return@streamRawPcm16Frames
                        if (!useMic && isDigitalSilence && captureHelper.isMediaAudioPlaying()) {
                            digitalSilenceCount++
                            if (digitalSilenceCount == 12) {
                                val hint = if (captureHelper.isHeadphoneConnected()) {
                                    "صدای داخلی در هدفون مسدود شد • حالت میکروفون را بزنید"
                                } else {
                                    "این اپ اجازه ضبط داخلی نداد • حالت میکروفون را تست کنید"
                                }
                                serviceScope.launch(Dispatchers.Main) {
                                    tvDetectedLang.text = hint
                                }
                            }
                            return@streamRawPcm16Frames
                        }
                        digitalSilenceCount = 0

                        val shouldSend = if (isActiveSpeech) {
                            trailingSilenceBudget = 8 // ~1.3 ثانیه سکوت انتهایی برای پایان خودکار جمله در Live VAD
                            true
                        } else if (trailingSilenceBudget > 0) {
                            trailingSilenceBudget--
                            true
                        } else {
                            false
                        }

                        if (shouldSend) {
                            val b64 = Base64.encodeToString(pcm16k, Base64.NO_WRAP)
                            val payload = JSONObject().apply {
                                put("type", "audio")
                                put("data", b64)
                            }.toString()
                            try {
                                liveWebSocket?.send(payload)
                            } catch (_: Exception) {
                            }
                        } else {
                            val now = System.currentTimeMillis()
                            if (now - lastPingAt >= 15000L) {
                                lastPingAt = now
                                try {
                                    liveWebSocket?.send("""{"type":"ping"}""")
                                } catch (_: Exception) {
                                }
                            }
                        }
                    }
                )
            }

            while (!wsClosed.get() && coroutineScopeIsActive()) {
                delay(180L)
            }
            wsSessionActive.set(false)
            producerJob?.cancel()
            closeLiveSocket()

            if (!everConnected) {
                return true
            }
            delay(1000L)
        }
        return false
    }

    private suspend fun coroutineScopeIsActive(): Boolean = withContext(Dispatchers.IO) { isActive }

    private fun startAdaptiveRestLoop(captureHelper: AudioCaptureHelper) {
        val seqCounter = AtomicLong(0L)
        val audioChannel = Channel<Pair<Long, CapturedAudioChunk>>(
            capacity = 2,
            onBufferOverflow = BufferOverflow.DROP_OLDEST
        )

        producerJob?.cancel()
        producerJob = serviceScope.launch(Dispatchers.IO) {
            var digitalSilenceCount = 0
            val onChunk: (CapturedAudioChunk) -> Unit = { chunk ->
                if (!isTranslationPaused) {
                    val hasSpeechEnergy = chunk.isLikelySpeech && (chunk.rms >= 42.0 || chunk.peak >= 220)
                    if (chunk.isDigitalSilence && captureHelper.isMediaAudioPlaying()) {
                        digitalSilenceCount++
                        if (digitalSilenceCount >= 2) {
                            val hint = if (captureHelper.isHeadphoneConnected()) {
                                "صدای داخلی در هدفون مسدود شد • حالت میکروفون را بزنید"
                            } else {
                                "این اپ اجازه ضبط داخلی نداد • حالت میکروفون را تست کنید"
                            }
                            serviceScope.launch(Dispatchers.Main) {
                                tvDetectedLang.text = hint
                            }
                        }
                    } else {
                        digitalSilenceCount = 0
                        if (hasSpeechEnergy) {
                            val seq = seqCounter.incrementAndGet()
                            audioChannel.trySend(seq to chunk)
                        }
                    }
                }
            }

            if (activeAudioSourceMode == "mic") {
                captureHelper.streamMicCaptureChunks(
                    chunkDurationMs = 2600L,
                    overlapMs = 350L,
                    shouldContinue = { isActive && activeAudioSourceMode == "mic" },
                    isPaused = { isTranslationPaused },
                    onChunk = onChunk
                )
            } else {
                captureHelper.streamPlaybackCaptureChunks(
                    chunkDurationMs = 2600L,
                    overlapMs = 350L,
                    shouldContinue = { isActive && activeAudioSourceMode != "mic" },
                    isPaused = { isTranslationPaused },
                    onChunk = onChunk
                )
            }
            audioChannel.close()
        }

        consumerJob?.cancel()
        consumerJob = serviceScope.launch(Dispatchers.IO) {
            lastContextLine = ""
            var cooldownUntilMs = 0L

            for ((_, chunk) in audioChannel) {
                if (!isActive) break
                val now = System.currentTimeMillis()
                if (now < cooldownUntilMs) {
                    val waitSec = ((cooldownUntilMs - now) / 1000L).coerceAtLeast(1L)
                    withContext(Dispatchers.Main) {
                        tvDetectedLang.text = "استراحت کوتاه سهمیه (\${waitSec}ثانیه)..."
                    }
                    delay((cooldownUntilMs - now).coerceAtMost(4000L))
                    continue
                }

                val epochAtStart = clearEpoch
                val outcome = if (isTranslationPaused) {
                    TranslationOutcome.NoSpeech
                } else {
                    geminiClient.transcribeAndTranslate(
                        chunk.wavBytes,
                        "audio/wav",
                        lastContextLine,
                        preferLiveEndpoint = true
                    )
                }

                if (epochAtStart != clearEpoch) continue
                when (outcome) {
                    is TranslationOutcome.Success -> {
                        appendCaptionToOverlay(outcome.caption, epochAtStart, captureHelper)
                    }
                    is TranslationOutcome.NoSpeech -> {
                    }
                    is TranslationOutcome.Error -> {
                        val msg = outcome.message
                        withContext(Dispatchers.Main) {
                            tvDetectedLang.text = msg
                        }
                        if (msg.contains("429") || msg.contains("سقف")) {
                            cooldownUntilMs = System.currentTimeMillis() + 12_000L
                        } else {
                            delay(350L)
                        }
                    }
                }
            }
        }
    }

    private fun copyCurrentTranscript() {
        if (latestSpanish.isBlank() && latestPersian.isBlank()) return
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val combined = "ES:\\n\$latestSpanish\\n\\nFA:\\n\$latestPersian"
        clipboard.setPrimaryClip(ClipData.newPlainText("live idioma", combined))
        Toast.makeText(this, "متن اسپانیایی و فارسی کپی شد", Toast.LENGTH_SHORT).show()
    }

    private fun saveCurrentTranscript() {
        if (latestSpanish.isBlank() && latestPersian.isBlank()) return
        repository.saveTranscript(
            title = "زیرنویس زنده \${System.currentTimeMillis() / 1000}",
            spanish = latestSpanish,
            persian = latestPersian,
            detectedLanguage = tvDetectedLang.text.toString()
        )
        Toast.makeText(this, "در حافظه live idioma ذخیره شد", Toast.LENGTH_SHORT).show()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "مترجم شناور ویدیو",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "نمایش پنجره شناور ترجمه اسپانیایی و فارسی روی سایر اپ‌ها"
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(): Notification {
        val stopIntent = Intent(this, FloatingTranslatorService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this,
            0,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("live idioma فعال است")
            .setContentText("در حال ترجمه همزمان ویدیوها به اسپانیایی و فارسی")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "خروج", stopPendingIntent)
            .build()
    }

    override fun onDestroy() {
        super.onDestroy()
        isRunning = false
        closeLiveSocket()
        producerJob?.cancel()
        consumerJob?.cancel()
        serviceScope.cancel()
        mediaProjection?.unregisterCallback(projectionCallback)
        mediaProjection?.stop()
        ttsSpeaker.shutdown()
        if (::overlayView.isInitialized && overlayView.isAttachedToWindow) {
            windowManager.removeView(overlayView)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
`,
  },
  {
    path: 'app/src/main/AndroidManifest.xml',
    label: 'AndroidManifest.xml',
    language: 'xml',
    description:
      'مجوزهای SYSTEM_ALERT_WINDOW، FOREGROUND_SERVICE_MEDIA_PROJECTION و تنظیمات سرویس پس‌زمینه',
    content: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:roundIcon="@mipmap/ic_launcher"
        android:label="live idioma"
        android:supportsRtl="true"
        android:theme="@style/Theme.Material3.Dark.NoActionBar">

        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <service
            android:name=".FloatingTranslatorService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="mediaProjection|microphone" />
    </application>
</manifest>
`,
  },
  {
    path: 'app/src/main/java/com/floatinglingua/app/MainActivity.kt',
    label: 'MainActivity.kt',
    language: 'kotlin',
    description:
      'رابط ۳ تب کامل (پنجره شناور + تنظیمات، ضبط زنده و فایل صوتی، آرشیو قابل جستجو و روخوانی اسپانیایی)',
    content: `package com.floatinglingua.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.Editable
import android.text.SpannableString
import android.text.Spanned
import android.text.TextPaint
import android.text.TextWatcher
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var prefs: android.content.SharedPreferences
    private lateinit var repository: TranscriptRepository
    private lateinit var ttsSpeaker: TtsSpeaker
    private lateinit var geminiClient: GeminiTranslatorClient
    private lateinit var audioHelper: AudioCaptureHelper

    // Navigation & tabs
    private lateinit var tabOverlay: View
    private lateinit var tabCapture: View
    private lateinit var tabArchive: View
    private lateinit var navOverlay: Button
    private lateinit var navCapture: Button
    private lateinit var navArchive: Button

    // Overlay & backend settings controls
    private lateinit var tvOpacityValue: TextView
    private lateinit var tvSpeechRateValue: TextView
    private lateinit var etBackendUrl: EditText
    private lateinit var tvBackendStatus: TextView
    private lateinit var btnSaveBackendUrl: Button
    private lateinit var btnTestBackendUrl: Button

    // Live capture controls
    private lateinit var tvCaptureStatus: TextView
    private lateinit var btnMicRecord: Button
    private lateinit var btnMicPause: Button
    private lateinit var btnPickAudio: Button
    private lateinit var tvCaptureLang: TextView
    private lateinit var tvCaptureSpanish: TextView
    private lateinit var tvCapturePersian: TextView
    private lateinit var btnCaptureSpeak: Button
    private lateinit var btnCaptureCopy: Button
    private lateinit var btnCaptureSave: Button

    // Archive controls
    private lateinit var etArchiveSearch: EditText
    private lateinit var tvArchiveCount: TextView
    private lateinit var tvArchiveEmpty: TextView
    private lateinit var archiveListContainer: LinearLayout

    // Live capture state
    @Volatile
    private var isMicRecording = false
    @Volatile
    private var isMicPaused = false
    private var micJob: Job? = null
    private var pendingMicStartAfterPerm = false

    private var capturedLang = "در انتظار ضبط یا فایل صوتی"
    private var capturedSpanish = ""
    private var capturedPersian = ""

    private val projectionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == Activity.RESULT_OK && result.data != null) {
                val serviceIntent = Intent(this, FloatingTranslatorService::class.java).apply {
                    action = FloatingTranslatorService.ACTION_START
                    putExtra(FloatingTranslatorService.EXTRA_RESULT_CODE, result.resultCode)
                    putExtra(FloatingTranslatorService.EXTRA_RESULT_DATA, result.data)
                }
                ContextCompat.startForegroundService(this, serviceIntent)
                moveTaskToBack(true)
            } else {
                Toast.makeText(this, "اجازه ضبط صدای ویدیوها صادر نشد", Toast.LENGTH_SHORT).show()
            }
        }

    private val overlayPermLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            if (pendingMicStartAfterPerm) {
                pendingMicStartAfterPerm = false
                if (hasMicPermission()) {
                    startMicRecording()
                } else {
                    Toast.makeText(this, "اجازه دسترسی به میکروفون داده نشد", Toast.LENGTH_SHORT).show()
                }
            } else if ((prefs.getString("audioSourceMode", "playback") ?: "playback") == "mic") {
                if (hasMicPermission()) {
                    val serviceIntent = Intent(this, FloatingTranslatorService::class.java).apply {
                        action = FloatingTranslatorService.ACTION_START
                    }
                    ContextCompat.startForegroundService(this, serviceIntent)
                    moveTaskToBack(true)
                } else {
                    Toast.makeText(this, "برای حالت میکروفون، اجازه دسترسی به صدا را تأیید کنید", Toast.LENGTH_SHORT).show()
                }
            } else if (hasMicPermission()) {
                requestScreenAudioProjection()
            } else {
                Toast.makeText(this, "برای ضبط صدای ویدیو، اجازه دسترسی به صدا را تأیید کنید", Toast.LENGTH_SHORT).show()
            }
        }

    private val audioPickerLauncher =
        registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
            if (uri != null) {
                processPickedAudioUri(uri)
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = getSharedPreferences("live_idioma_prefs", MODE_PRIVATE)
        repository = TranscriptRepository(this)
        ttsSpeaker = TtsSpeaker(this)
        geminiClient = GeminiTranslatorClient(BuildConfig.GEMINI_API_KEY) {
            prefs.getString("backendUrl", BuildConfig.BACKEND_URL) ?: BuildConfig.BACKEND_URL
        }
        audioHelper = AudioCaptureHelper(this)

        bindViews()
        setupTabs()
        setupOverlayTab()
        setupCaptureTab()
        setupArchiveTab()
        selectTab(0)
    }

    override fun onResume() {
        super.onResume()
        renderArchiveList()
    }

    private fun bindViews() {
        tabOverlay = findViewById(R.id.tab_overlay)
        tabCapture = findViewById(R.id.tab_capture)
        tabArchive = findViewById(R.id.tab_archive)
        navOverlay = findViewById(R.id.nav_overlay)
        navCapture = findViewById(R.id.nav_capture)
        navArchive = findViewById(R.id.nav_archive)

        tvOpacityValue = findViewById(R.id.tv_opacity_value)
        tvSpeechRateValue = findViewById(R.id.tv_speech_rate_value)
        etBackendUrl = findViewById(R.id.et_backend_url)
        tvBackendStatus = findViewById(R.id.tv_backend_status)
        btnSaveBackendUrl = findViewById(R.id.btn_save_backend_url)
        btnTestBackendUrl = findViewById(R.id.btn_test_backend_url)

        tvCaptureStatus = findViewById(R.id.tv_capture_status)
        btnMicRecord = findViewById(R.id.btn_mic_record)
        btnMicPause = findViewById(R.id.btn_mic_pause)
        btnPickAudio = findViewById(R.id.btn_pick_audio)
        tvCaptureLang = findViewById(R.id.tv_capture_lang)
        tvCaptureSpanish = findViewById(R.id.tv_capture_spanish)
        tvCapturePersian = findViewById(R.id.tv_capture_persian)
        btnCaptureSpeak = findViewById(R.id.btn_capture_speak)
        btnCaptureCopy = findViewById(R.id.btn_capture_copy)
        btnCaptureSave = findViewById(R.id.btn_capture_save)

        etArchiveSearch = findViewById(R.id.et_archive_search)
        tvArchiveCount = findViewById(R.id.tv_archive_count)
        tvArchiveEmpty = findViewById(R.id.tv_archive_empty)
        archiveListContainer = findViewById(R.id.archive_list_container)
    }

    private fun setupTabs() {
        navOverlay.setOnClickListener { selectTab(0) }
        navCapture.setOnClickListener { selectTab(1) }
        navArchive.setOnClickListener {
            selectTab(2)
            renderArchiveList()
        }
    }

    private fun selectTab(index: Int) {
        tabOverlay.visibility = if (index == 0) View.VISIBLE else View.GONE
        tabCapture.visibility = if (index == 1) View.VISIBLE else View.GONE
        tabArchive.visibility = if (index == 2) View.VISIBLE else View.GONE

        val activeBg = Color.parseColor("#38BDF8")
        val inactiveBg = Color.parseColor("#1E293B")
        val activeText = Color.parseColor("#090B10")
        val inactiveText = Color.parseColor("#CBD5E1")

        listOf(navOverlay, navCapture, navArchive).forEachIndexed { idx, btn ->
            val selected = idx == index
            btn.setBackgroundColor(if (selected) activeBg else inactiveBg)
            btn.setTextColor(if (selected) activeText else inactiveText)
        }
    }

    private fun setupOverlayTab() {
        findViewById<Button>(R.id.btn_launch_floating).setOnClickListener {
            ensureOverlayAndStart()
        }

        val colorButtons = mapOf(
            R.id.btn_color_dark to "#090B10",
            R.id.btn_color_slate to "#0F172A",
            R.id.btn_color_indigo to "#1E1B4B",
            R.id.btn_color_emerald to "#14261C",
            R.id.btn_color_purple to "#4C1D95",
            R.id.btn_color_plum to "#2A1525"
        )
        fun refreshColorHighlights(selectedHex: String) {
            colorButtons.forEach { (viewId, hex) ->
                val btn = findViewById<Button>(viewId)
                val active = hex.equals(selectedHex, ignoreCase = true)
                btn.background = GradientDrawable().apply {
                    setColor(Color.parseColor(hex))
                    cornerRadius = 10f * resources.displayMetrics.density
                    setStroke(
                        if (active) (2 * resources.displayMetrics.density).toInt() else (1 * resources.displayMetrics.density).toInt(),
                        if (active) Color.parseColor("#38BDF8") else Color.parseColor("#33FFFFFF")
                    )
                }
            }
        }
        refreshColorHighlights(prefs.getString("bgColor", "#090B10") ?: "#090B10")
        colorButtons.forEach { (viewId, hex) ->
            findViewById<Button>(viewId).setOnClickListener {
                prefs.edit().putString("bgColor", hex).apply()
                refreshColorHighlights(hex)
                notifyServicePrefsChanged()
                Toast.makeText(this, "رنگ پنجره شناور ذخیره شد", Toast.LENGTH_SHORT).show()
            }
        }

        val sizePresets = listOf(
            Triple(R.id.btn_size_small, 260, 120),
            Triple(R.id.btn_size_medium, 320, 155),
            Triple(R.id.btn_size_large, 375, 215)
        )
        val seekWidth = findViewById<SeekBar>(R.id.seek_window_width)
        val tvWidthValue = findViewById<TextView>(R.id.tv_width_value)
        fun refreshSizeHighlights(selectedWidthDp: Int) {
            sizePresets.forEach { (viewId, wDp, _) ->
                val btn = findViewById<Button>(viewId)
                val active = kotlin.math.abs(wDp - selectedWidthDp) <= 10
                btn.setBackgroundColor(Color.parseColor(if (active) "#38BDF8" else "#1E293B"))
                btn.setTextColor(Color.parseColor(if (active) "#090B10" else "#F8FAFC"))
            }
            tvWidthValue.text = "\${selectedWidthDp}dp"
            seekWidth.progress = (selectedWidthDp - 248).coerceIn(0, 162)
        }
        seekWidth.max = 162
        refreshSizeHighlights(prefs.getInt("windowWidthDp", 320).coerceIn(248, 410))
        seekWidth.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                val widthDp = (progress + 248).coerceIn(248, 410)
                tvWidthValue.text = "\${widthDp}dp"
                if (fromUser) {
                    prefs.edit().putInt("windowWidthDp", widthDp).apply()
                    sizePresets.forEach { (viewId, wDp, _) ->
                        val btn = findViewById<Button>(viewId)
                        val active = kotlin.math.abs(wDp - widthDp) <= 10
                        btn.setBackgroundColor(Color.parseColor(if (active) "#38BDF8" else "#1E293B"))
                        btn.setTextColor(Color.parseColor(if (active) "#090B10" else "#F8FAFC"))
                    }
                    notifyServicePrefsChanged()
                }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) {}
            override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })
        sizePresets.forEach { (viewId, wDp, hDp) ->
            findViewById<Button>(viewId).setOnClickListener {
                prefs.edit().putInt("windowWidthDp", wDp).putInt("captionHeightDp", hDp).apply()
                refreshSizeHighlights(wDp)
                notifyServicePrefsChanged()
                Toast.makeText(this, "اندازه پنجره شناور تغییر کرد", Toast.LENGTH_SHORT).show()
            }
        }

        val currentOpacity = prefs.getInt("opacity", 82).coerceIn(25, 98)
        val seekOpacity = findViewById<SeekBar>(R.id.seek_opacity)
        seekOpacity.max = 73
        seekOpacity.progress = currentOpacity - 25
        tvOpacityValue.text = "\${currentOpacity}%"
        seekOpacity.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                val opacity = (progress + 25).coerceIn(25, 98)
                tvOpacityValue.text = "\${opacity}%"
                if (fromUser) {
                    prefs.edit().putInt("opacity", opacity).apply()
                    notifyServicePrefsChanged()
                }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) {}
            override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })

        val currentRate = prefs.getFloat("speechRate", 0.85f).coerceIn(0.5f, 1.5f)
        ttsSpeaker.setRate(currentRate)
        val seekRate = findViewById<SeekBar>(R.id.seek_speech_rate)
        seekRate.max = 10
        seekRate.progress = ((currentRate - 0.5f) * 10f).toInt().coerceIn(0, 10)
        tvSpeechRateValue.text = String.format("%.2fx", currentRate)
        seekRate.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                val rate = (0.5f + progress * 0.1f).coerceIn(0.5f, 1.5f)
                tvSpeechRateValue.text = String.format("%.2fx", rate)
                if (fromUser) {
                    prefs.edit().putFloat("speechRate", rate).apply()
                    ttsSpeaker.setRate(rate)
                    notifyServicePrefsChanged()
                }
            }
            override fun onStartTrackingTouch(seekBar: SeekBar?) {}
            override fun onStopTrackingTouch(seekBar: SeekBar?) {}
        })

        val savedBackendUrl = prefs.getString("backendUrl", BuildConfig.BACKEND_URL) ?: BuildConfig.BACKEND_URL
        etBackendUrl.setText(savedBackendUrl)
        tvBackendStatus.text = when {
            savedBackendUrl.isNotBlank() -> "حالت بدون کلید فعال است (متصل به سرور برنامه)"
            BuildConfig.GEMINI_API_KEY.isNotBlank() && BuildConfig.GEMINI_API_KEY != "YOUR_GEMINI_API_KEY" ->
                "متصل با کلید Gemini بیلدشده (یا آدرس سرور Deploy شده را وارد کنید)"
            else -> "آدرس سرور Deploy شده را وارد کنید تا بدون کلید روی گوشی ترجمه شود"
        }

        btnSaveBackendUrl.setOnClickListener {
            val cleanUrl = etBackendUrl.text.toString().trim().trim('"', '\\'').trimEnd('/')
            if (cleanUrl.isNotEmpty() && !cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
                Toast.makeText(this, "آدرس سرور باید با https:// شروع شود", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            if (cleanUrl.contains("ais-dev-")) {
                tvBackendStatus.text = "لینک ais-dev مخصوص پیش‌نمایش است و در گوشی کار نمی‌کند؛ لینک Deploy شده را وارد کنید"
                Toast.makeText(this, "لینک پیش‌نمایش روی گوشی کار نمی‌کند؛ ابتدا Deploy کنید", Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }
            prefs.edit().putString("backendUrl", cleanUrl).apply()
            etBackendUrl.setText(cleanUrl)
            tvBackendStatus.text = if (cleanUrl.isNotEmpty()) {
                "آدرس سرور ذخیره شد؛ ترجمه بدون نیاز به کلید انجام می‌شود"
            } else {
                "آدرس سرور پاک شد؛ از کلید GEMINI_API_KEY بیلد استفاده می‌شود"
            }
            Toast.makeText(this, "تنظیمات سرور ذخیره شد", Toast.LENGTH_SHORT).show()
        }

        btnTestBackendUrl.setOnClickListener {
            val cleanUrl = etBackendUrl.text.toString().trim().trim('"', '\\'').trimEnd('/')
            if (cleanUrl.isBlank()) {
                tvBackendStatus.text = "ابتدا آدرس سرور (https://...) را وارد کنید"
                return@setOnClickListener
            }
            if (cleanUrl.contains("ais-dev-")) {
                tvBackendStatus.text = "لینک ais-dev نیاز به لاگین مرورگر دارد؛ ابتدا در AI Studio گزینه Deploy را بزنید"
                return@setOnClickListener
            }
            tvBackendStatus.text = "در حال بررسی اتصال به سرور..."
            btnTestBackendUrl.isEnabled = false
            uiScope.launch(Dispatchers.IO) {
                val (ok, msg) = geminiClient.checkBackendHealth(cleanUrl)
                withContext(Dispatchers.Main) {
                    btnTestBackendUrl.isEnabled = true
                    tvBackendStatus.text = msg
                    if (ok) {
                        prefs.edit().putString("backendUrl", cleanUrl).apply()
                    }
                }
            }
        }

        val btnSourcePlayback = findViewById<Button>(R.id.btn_source_playback)
        val btnSourceMic = findViewById<Button>(R.id.btn_source_mic)
        val tvSourceHint = findViewById<TextView>(R.id.tv_source_hint)
        fun refreshSourceButtons(mode: String) {
            val isPlayback = mode != "mic"
            btnSourcePlayback.setBackgroundColor(Color.parseColor(if (isPlayback) "#38BDF8" else "#1E293B"))
            btnSourcePlayback.setTextColor(Color.parseColor(if (isPlayback) "#090B10" else "#F8FAFC"))
            btnSourceMic.setBackgroundColor(Color.parseColor(if (!isPlayback) "#38BDF8" else "#1E293B"))
            btnSourceMic.setTextColor(Color.parseColor(if (!isPlayback) "#090B10" else "#F8FAFC"))
            tvSourceHint.text = if (isPlayback) {
                "حالت هدفون و اسپیکر: صدای داخلی ویدیوها بدون نویز محیط ضبط و ترجمه می‌شود"
            } else {
                "حالت میکروفون: مناسب مواقعی که اپلیکیشن خاصی ضبط صدای داخلی روی هدفون را محدود کرده است"
            }
        }
        refreshSourceButtons(prefs.getString("audioSourceMode", "playback") ?: "playback")
        btnSourcePlayback.setOnClickListener {
            prefs.edit().putString("audioSourceMode", "playback").apply()
            refreshSourceButtons("playback")
            notifyServicePrefsChanged()
        }
        btnSourceMic.setOnClickListener {
            prefs.edit().putString("audioSourceMode", "mic").apply()
            refreshSourceButtons("mic")
            notifyServicePrefsChanged()
        }
    }

    private fun notifyServicePrefsChanged() {
        if (!FloatingTranslatorService.isRunning) return
        val intent = Intent(this, FloatingTranslatorService::class.java).apply {
            action = FloatingTranslatorService.ACTION_REFRESH_PREFS
        }
        startService(intent)
    }

    private fun setupCaptureTab() {
        btnMicPause.isEnabled = false

        btnMicRecord.setOnClickListener {
            if (isMicRecording) {
                stopMicRecordingAndTranslate()
            } else {
                if (!hasMicPermission()) {
                    pendingMicStartAfterPerm = true
                    overlayPermLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                } else {
                    startMicRecording()
                }
            }
        }

        btnMicPause.setOnClickListener {
            if (!isMicRecording) return@setOnClickListener
            isMicPaused = !isMicPaused
            btnMicPause.text = if (isMicPaused) "ادامه ضبط" else "توقف موقت"
            tvCaptureStatus.text = if (isMicPaused) "ضبط موقتاً متوقف شد" else "در حال ضبط زنده از میکروفون..."
        }

        btnPickAudio.setOnClickListener {
            audioPickerLauncher.launch("audio/*")
        }

        btnCaptureSpeak.setOnClickListener {
            if (capturedSpanish.isBlank()) {
                Toast.makeText(this, "متن اسپانیایی برای روخوانی وجود ندارد", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            ttsSpeaker.speakSpanish(capturedSpanish)
        }

        btnCaptureCopy.setOnClickListener {
            if (capturedSpanish.isBlank() && capturedPersian.isBlank()) return@setOnClickListener
            copyBilingualToClipboard(capturedSpanish, capturedPersian)
        }

        btnCaptureSave.setOnClickListener {
            if (capturedSpanish.isBlank() && capturedPersian.isBlank()) {
                Toast.makeText(this, "ابتدا صوتی را ضبط یا ترجمه کنید", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            repository.saveTranscript(
                title = "ضبط زنده \${System.currentTimeMillis() / 1000}",
                spanish = capturedSpanish,
                persian = capturedPersian,
                detectedLanguage = capturedLang
            )
            Toast.makeText(this, "در آرشیو برنامه ذخیره شد", Toast.LENGTH_SHORT).show()
            renderArchiveList()
        }
    }

    private fun hasMicPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun startMicRecording() {
        isMicRecording = true
        isMicPaused = false
        btnMicRecord.text = "توقف و ترجمه"
        btnMicPause.isEnabled = true
        btnMicPause.text = "توقف موقت"
        btnPickAudio.isEnabled = false
        tvCaptureStatus.text = "در حال ضبط زنده... 00:00"

        micJob?.cancel()
        micJob = uiScope.launch(Dispatchers.IO) {
            val wavBytes = audioHelper.recordMicLoopWav(
                shouldContinue = { isMicRecording },
                isPaused = { isMicPaused },
                onTickSec = { sec ->
                    val mins = sec / 60
                    val rem = sec % 60
                    uiScope.launch(Dispatchers.Main) {
                        if (isMicRecording && !isMicPaused) {
                            tvCaptureStatus.text = String.format("در حال ضبط زنده... %02d:%02d", mins, rem)
                        }
                    }
                }
            )

            withContext(Dispatchers.Main) {
                btnMicRecord.text = "شروع ضبط زنده"
                btnMicPause.isEnabled = false
                btnMicPause.text = "توقف موقت"
                btnPickAudio.isEnabled = true
            }

            if (wavBytes == null) {
                withContext(Dispatchers.Main) {
                    tvCaptureStatus.text = "صدایی ضبط نشد یا دسترسی میکروفون مسدود بود"
                }
                return@launch
            }

            translateAudioBytes(wavBytes, "audio/wav")
        }
    }

    private fun stopMicRecordingAndTranslate() {
        isMicRecording = false
        isMicPaused = false
        tvCaptureStatus.text = "در حال تبدیل گفتار به اسپانیایی و فارسی..."
    }

    private fun processPickedAudioUri(uri: Uri) {
        tvCaptureStatus.text = "در حال خواندن و ترجمه فایل صوتی..."
        uiScope.launch(Dispatchers.IO) {
            val mimeType = contentResolver.getType(uri) ?: "audio/mpeg"
            val bytes = try {
                contentResolver.openInputStream(uri)?.use { it.readBytes() }
            } catch (_: Exception) {
                null
            }

            if (bytes == null || bytes.isEmpty()) {
                withContext(Dispatchers.Main) {
                    tvCaptureStatus.text = "خطا در خواندن فایل صوتی انتخاب‌شده"
                }
                return@launch
            }
            translateAudioBytes(bytes, mimeType)
        }
    }

    private suspend fun translateAudioBytes(bytes: ByteArray, mimeType: String) {
        withContext(Dispatchers.Main) {
            tvCaptureStatus.text = "در حال ترجمه با هوش مصنوعی..."
        }
        when (val outcome = geminiClient.transcribeAndTranslate(bytes, mimeType)) {
            is TranslationOutcome.Success -> {
                val cap = outcome.caption
                withContext(Dispatchers.Main) {
                    capturedLang = cap.detectedLanguage
                    capturedSpanish = cap.spanish.ifBlank { "متن اسپانیایی دریافت نشد" }
                    capturedPersian = cap.persian.ifBlank { "ترجمه فارسی دریافت نشد" }
                    tvCaptureLang.text = "زبان شناسایی‌شده: \$capturedLang"
                    tvCaptureSpanish.text = capturedSpanish
                    tvCapturePersian.text = capturedPersian
                    tvCaptureStatus.text = "ترجمه آماده است"
                }
            }
            is TranslationOutcome.NoSpeech -> {
                withContext(Dispatchers.Main) {
                    tvCaptureStatus.text = "گفتار واضحی در این صدا تشخیص داده نشد"
                }
            }
            is TranslationOutcome.Error -> {
                withContext(Dispatchers.Main) {
                    tvCaptureStatus.text = outcome.message
                }
            }
        }
    }

    private fun setupArchiveTab() {
        etArchiveSearch.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                renderArchiveList()
            }
            override fun afterTextChanged(s: Editable?) {}
        })
    }

    private fun renderArchiveList() {
        if (!::archiveListContainer.isInitialized) return
        val query = etArchiveSearch.text?.toString()?.trim()?.lowercase() ?: ""
        val allItems = repository.getAllTranscripts()
        val filtered = if (query.isEmpty()) {
            allItems
        } else {
            allItems.filter {
                it.title.lowercase().contains(query) ||
                    it.spanish.lowercase().contains(query) ||
                    it.persian.lowercase().contains(query) ||
                    it.detectedLanguage.lowercase().contains(query)
            }
        }

        tvArchiveCount.text = "\${filtered.size} مورد"
        archiveListContainer.removeAllViews()
        tvArchiveEmpty.visibility = if (filtered.isEmpty()) View.VISIBLE else View.GONE

        val density = resources.displayMetrics.density
        val padPx = (14 * density).toInt()
        val gapPx = (10 * density).toInt()

        for (item in filtered) {
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(padPx, padPx, padPx, padPx)
                background = GradientDrawable().apply {
                    setColor(Color.parseColor("#131924"))
                    cornerRadius = 16 * density
                    setStroke((1 * density).toInt(), Color.parseColor("#26FFFFFF"))
                }
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    bottomMargin = gapPx
                }
            }

            val headerTv = TextView(this).apply {
                text = "\${item.title} • \${item.detectedLanguage}"
                setTextColor(Color.parseColor("#38BDF8"))
                textSize = 12f
            }
            val esTv = TextView(this).apply {
                text = makeWordsClickable(item.spanish, isSpanish = true)
                setTextColor(Color.parseColor("#F8FAFC"))
                textSize = 14f
                setLineSpacing(4f * density, 1f)
                textDirection = View.TEXT_DIRECTION_LTR
                movementMethod = LinkMovementMethod.getInstance()
                highlightColor = Color.parseColor("#3338BDF8")
                setPadding(0, (6 * density).toInt(), 0, (6 * density).toInt())
            }
            val faTv = TextView(this).apply {
                text = makeWordsClickable(item.persian, isSpanish = false)
                setTextColor(Color.parseColor("#BAE6FD"))
                textSize = 14f
                setLineSpacing(4f * density, 1f)
                textDirection = View.TEXT_DIRECTION_RTL
                movementMethod = LinkMovementMethod.getInstance()
                highlightColor = Color.parseColor("#3338BDF8")
                setPadding(0, 0, 0, (8 * density).toInt())
            }

            val btnRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
            }
            val speakBtn = Button(this).apply {
                text = "خواندن ES"
                textSize = 11f
                setBackgroundColor(Color.parseColor("#0EA5E9"))
                setTextColor(Color.parseColor("#090B10"))
                setOnClickListener {
                    ttsSpeaker.speakSpanish(item.spanish, item.id)
                }
            }
            val pauseBtn = Button(this).apply {
                val isPausedThis = ttsSpeaker.isTagPaused(item.id)
                text = if (isPausedThis) "ادامه" else "پاز"
                textSize = 11f
                setBackgroundColor(
                    if (isPausedThis) Color.parseColor("#F59E0B") else Color.parseColor("#334155")
                )
                setTextColor(
                    if (isPausedThis) Color.parseColor("#090B10") else Color.parseColor("#F8FAFC")
                )
                setOnClickListener {
                    if (ttsSpeaker.isTagActive(item.id)) {
                        val pausedNow = ttsSpeaker.togglePause()
                        text = if (pausedNow) "ادامه" else "پاز"
                        setBackgroundColor(
                            if (pausedNow) Color.parseColor("#F59E0B") else Color.parseColor("#334155")
                        )
                        setTextColor(
                            if (pausedNow) Color.parseColor("#090B10") else Color.parseColor("#F8FAFC")
                        )
                    } else {
                        Toast.makeText(this@MainActivity, "ابتدا «خواندن ES» را بزنید", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            val copyBtn = Button(this).apply {
                text = "کپی"
                textSize = 11f
                setBackgroundColor(Color.parseColor("#1E293B"))
                setTextColor(Color.parseColor("#F8FAFC"))
                setOnClickListener { copyBilingualToClipboard(item.spanish, item.persian) }
            }
            val delBtn = Button(this).apply {
                text = "حذف"
                textSize = 11f
                setBackgroundColor(Color.parseColor("#3F1D2B"))
                setTextColor(Color.parseColor("#FDA4AF"))
                setOnClickListener {
                    if (ttsSpeaker.isTagActive(item.id)) {
                        ttsSpeaker.stop()
                    }
                    repository.deleteTranscript(item.id)
                    renderArchiveList()
                    Toast.makeText(this@MainActivity, "از آرشیو حذف شد", Toast.LENGTH_SHORT).show()
                }
            }

            val btnParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = (6 * density).toInt()
            }
            btnRow.addView(speakBtn, btnParams)
            btnRow.addView(pauseBtn, btnParams)
            btnRow.addView(copyBtn, btnParams)
            btnRow.addView(delBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

            card.addView(headerTv)
            card.addView(esTv)
            card.addView(faTv)
            card.addView(btnRow)
            archiveListContainer.addView(card)
        }
    }

    private fun makeWordsClickable(text: String, isSpanish: Boolean): SpannableString {
        val spannable = SpannableString(text)
        val wordRegex = Regex("[\\\\p{L}\\\\p{N}\\\\p{M}]+(?:['’\\\\-\\\\u200C][\\\\p{L}\\\\p{N}\\\\p{M}]+)*")
        for (match in wordRegex.findAll(text)) {
            val clickedWord = match.value
            val start = match.range.first
            val end = match.range.last + 1
            val span = object : ClickableSpan() {
                override fun onClick(widget: View) {
                    showWordMeaningDialog(clickedWord, text, isSpanish)
                }

                override fun updateDrawState(ds: TextPaint) {
                    ds.isUnderlineText = false
                }
            }
            spannable.setSpan(span, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        return spannable
    }

    private fun showWordMeaningDialog(word: String, sentence: String, isSpanish: Boolean) {
        var speakTarget = if (isSpanish) word else ""
        val messageView = TextView(this).apply {
            text = "در حال دریافت معنی و توضیح «\$word»..."
            setTextColor(Color.parseColor("#E2E8F0"))
            textSize = 14f
            val pad = (18 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad / 2, pad, pad / 2)
        }

        val dialog = AlertDialog.Builder(this)
            .setTitle("معنی کلمه: \$word")
            .setView(messageView)
            .setPositiveButton("تلفظ ES") { _, _ ->
                if (speakTarget.isNotBlank()) {
                    ttsSpeaker.speakSpanish(speakTarget)
                }
            }
            .setNegativeButton("بستن", null)
            .create()

        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.visibility =
            if (speakTarget.isNotBlank()) View.VISIBLE else View.GONE

        uiScope.launch(Dispatchers.IO) {
            when (val result = geminiClient.lookupWordMeaning(word, sentence, isSpanish)) {
                is WordLookupOutcome.Success -> {
                    val info = result.info
                    if (info.spanishEquivalent.isNotBlank()) {
                        speakTarget = info.spanishEquivalent
                    }
                    val lines = buildString {
                        append("نقش: ").append(info.partOfSpeech).append("\\n\\n")
                        append("معنی: ").append(info.meaningPersian)
                        if (info.spanishEquivalent.isNotBlank() && !isSpanish) {
                            append("\\n\\nمعادل اسپانیایی: ").append(info.spanishEquivalent)
                        }
                        if (info.contextNote.isNotBlank()) {
                            append("\\n\\nکاربرد در جمله:\\n").append(info.contextNote)
                        }
                    }
                    withContext(Dispatchers.Main) {
                        if (!isFinishing && !isDestroyed && dialog.isShowing) {
                            messageView.text = lines
                            dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.visibility =
                                if (speakTarget.isNotBlank()) View.VISIBLE else View.GONE
                        }
                    }
                }
                is WordLookupOutcome.Error -> {
                    withContext(Dispatchers.Main) {
                        if (!isFinishing && !isDestroyed && dialog.isShowing) {
                            messageView.text = result.message
                        }
                    }
                }
            }
        }
    }

    private fun copyBilingualToClipboard(spanish: String, persian: String) {
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val combined = "ES:\\n\$spanish\\n\\nFA:\\n\$persian"
        clipboard.setPrimaryClip(ClipData.newPlainText("live idioma", combined))
        Toast.makeText(this, "متن اسپانیایی و فارسی کپی شد", Toast.LENGTH_SHORT).show()
    }

    private fun ensureOverlayAndStart() {
        if (!Settings.canDrawOverlays(this)) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:\$packageName")
            )
            startActivity(intent)
            Toast.makeText(
                this,
                "لطفاً گزینه Display over other apps را برای live idioma فعال کنید",
                Toast.LENGTH_LONG
            ).show()
            return
        }

        val perms = mutableListOf(Manifest.permission.RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        pendingMicStartAfterPerm = false
        overlayPermLauncher.launch(perms.toTypedArray())
    }

    private fun requestScreenAudioProjection() {
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projectionLauncher.launch(manager.createScreenCaptureIntent())
    }

    override fun onDestroy() {
        super.onDestroy()
        isMicRecording = false
        micJob?.cancel()
        uiScope.cancel()
        ttsSpeaker.shutdown()
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/floatinglingua/app/AudioCaptureHelper.kt',
    label: 'AudioCaptureHelper.kt',
    language: 'kotlin',
    description:
      'ضبط پیوسته صدای داخلی اپلیکیشن‌ها (سازگار با هدفون و بلوتوث) و میکروفون همراه با تشخیص سکوت VAD',
    content: `package com.floatinglingua.app

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Process
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.sqrt

data class CapturedAudioChunk(
    val wavBytes: ByteArray,
    val rms: Double,
    val peak: Int,
    val isDigitalSilence: Boolean,
    val isLikelySpeech: Boolean,
    val durationMs: Long
)

class AudioCaptureHelper(
    private val context: Context,
    private val mediaProjection: MediaProjection? = null
) {
    private val targetSampleRate = 16000
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    fun isHeadphoneConnected(): Boolean {
        val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        return outputs.any { dev ->
            when (dev.type) {
                AudioDeviceInfo.TYPE_WIRED_HEADSET,
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                AudioDeviceInfo.TYPE_USB_HEADSET,
                AudioDeviceInfo.TYPE_USB_DEVICE -> true
                else -> Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    (dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        dev.type == AudioDeviceInfo.TYPE_BLE_SPEAKER ||
                        dev.type == AudioDeviceInfo.TYPE_BLE_BROADCAST)
            }
        }
    }

    fun isMediaAudioPlaying(): Boolean {
        return try {
            audioManager.isMusicActive
        } catch (_: Exception) {
            false
        }
    }

    @SuppressLint("MissingPermission")
    fun streamRawPcm16Frames(
        frameDurationMs: Long = 160L,
        useMic: Boolean,
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onFrame: (pcm16k: ByteArray, isActiveSpeech: Boolean, isDigitalSilence: Boolean) -> Unit
    ) {
        var recorder: AudioRecord? = null
        var captureRate = targetSampleRate
        var minBuf = 4096

        if (useMic) {
            val rawMinBuf = AudioRecord.getMinBufferSize(
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            minBuf = if (rawMinBuf > 0) rawMinBuf else 4096
            recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    targetSampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 4
                )
            } catch (_: Exception) {
                null
            }
            if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder?.release()
                recorder = try {
                    AudioRecord(
                        MediaRecorder.AudioSource.MIC,
                        targetSampleRate,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        minBuf * 4
                    )
                } catch (_: Exception) {
                    null
                }
            }
        } else {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
            val projection = mediaProjection ?: return
            val config = AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .excludeUid(Process.myUid())
                .build()

            for (candidateRate in listOf(16000, 48000, 44100)) {
                val rawMinBuf = AudioRecord.getMinBufferSize(
                    candidateRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                )
                val safeMin = if (rawMinBuf > 0) rawMinBuf else 4096
                val fmt = AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(candidateRate)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .build()
                val candidate = try {
                    AudioRecord.Builder()
                        .setAudioFormat(fmt)
                        .setBufferSizeInBytes(safeMin * 4)
                        .setAudioPlaybackCaptureConfig(config)
                        .build()
                } catch (_: Exception) {
                    null
                }
                if (candidate != null && candidate.state == AudioRecord.STATE_INITIALIZED) {
                    recorder = candidate
                    captureRate = candidateRate
                    minBuf = safeMin
                    break
                } else {
                    candidate?.release()
                }
            }
        }

        val activeRecorder = recorder ?: return
        if (activeRecorder.state != AudioRecord.STATE_INITIALIZED) {
            activeRecorder.release()
            return
        }

        val readBuf = ByteArray(minBuf.coerceAtMost(4096))
        val targetFrameBytes = (((captureRate * 2L * frameDurationMs) / 1000L).toInt() and -2).coerceAtLeast(640)
        val pcmAccumulator = ByteArrayOutputStream(targetFrameBytes * 2)

        try {
            activeRecorder.startRecording()
            while (shouldContinue()) {
                val read = activeRecorder.read(readBuf, 0, readBuf.size)
                if (isPaused()) {
                    pcmAccumulator.reset()
                    continue
                }
                if (read > 0) {
                    pcmAccumulator.write(readBuf, 0, read)
                }
                if (pcmAccumulator.size() >= targetFrameBytes) {
                    val rawFrame = pcmAccumulator.toByteArray()
                    pcmAccumulator.reset()
                    val pcm16k = resamplePcm16(rawFrame, captureRate, targetSampleRate)
                    val sampleCount = pcm16k.size / 2
                    if (sampleCount > 0) {
                        var sumSq = 0.0
                        var peak = 0
                        for (i in 0 until sampleCount) {
                            val low = pcm16k[i * 2].toInt() and 0xFF
                            val high = pcm16k[i * 2 + 1].toInt()
                            val sample = (high shl 8) or low
                            val mag = abs(sample)
                            if (mag > peak) peak = mag
                            sumSq += sample.toDouble() * sample.toDouble()
                        }
                        val rms = sqrt(sumSq / sampleCount)
                        val isDigitalSilence = peak == 0
                        val isActiveSpeech = rms >= 32.0 || peak >= 180
                        val outPcm = if (isActiveSpeech && peak in 180..9000) {
                            val gain = (14000f / peak.toFloat()).coerceIn(1.0f, 4.5f)
                            applyGainPcm16(pcm16k, gain)
                        } else {
                            pcm16k
                        }
                        onFrame(outPcm, isActiveSpeech, isDigitalSilence)
                    }
                }
            }
            if (activeRecorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                activeRecorder.stop()
            }
        } catch (_: Exception) {
        } finally {
            activeRecorder.release()
        }
    }

    @SuppressLint("MissingPermission")
    fun streamPlaybackCaptureChunks(
        chunkDurationMs: Long = 2600L,
        overlapMs: Long = 350L,
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onChunk: (CapturedAudioChunk) -> Unit
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val projection = mediaProjection ?: return

        val config = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .excludeUid(Process.myUid())
            .build()

        // برخی هدفون‌های بلوتوث/USB فقط در 48kHz یا 44.1kHz خروجی PlaybackCapture می‌دهند
        var recorder: AudioRecord? = null
        var captureRate = targetSampleRate
        var minBuf = 4096

        for (candidateRate in listOf(16000, 48000, 44100)) {
            val rawMinBuf = AudioRecord.getMinBufferSize(
                candidateRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            val safeMin = if (rawMinBuf > 0) rawMinBuf else 4096
            val fmt = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(candidateRate)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build()
            val candidate = try {
                AudioRecord.Builder()
                    .setAudioFormat(fmt)
                    .setBufferSizeInBytes(safeMin * 4)
                    .setAudioPlaybackCaptureConfig(config)
                    .build()
            } catch (_: Exception) {
                null
            }
            if (candidate != null && candidate.state == AudioRecord.STATE_INITIALIZED) {
                recorder = candidate
                captureRate = candidateRate
                minBuf = safeMin
                break
            } else {
                candidate?.release()
            }
        }

        val activeRecorder = recorder ?: return
        val buffer = ByteArray(minBuf)
        val pcmStream = ByteArrayOutputStream()
        val tailBytesTarget = (((captureRate * 2L * overlapMs) / 1000L).toInt() and -2).coerceAtLeast(0)
        var overlapTail = ByteArray(0)
        var chunkStartMs = System.currentTimeMillis()

        try {
            activeRecorder.startRecording()
            while (shouldContinue()) {
                val read = activeRecorder.read(buffer, 0, buffer.size)
                if (isPaused()) {
                    pcmStream.reset()
                    overlapTail = ByteArray(0)
                    chunkStartMs = System.currentTimeMillis()
                    continue
                }
                if (read > 0) {
                    pcmStream.write(buffer, 0, read)
                }
                val elapsed = System.currentTimeMillis() - chunkStartMs
                if (elapsed >= chunkDurationMs) {
                    val freshPcm = pcmStream.toByteArray()
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    if (freshPcm.isNotEmpty()) {
                        val combined = if (overlapTail.isNotEmpty()) overlapTail + freshPcm else freshPcm
                        overlapTail = if (tailBytesTarget > 0 && freshPcm.size > tailBytesTarget) {
                            freshPcm.copyOfRange(freshPcm.size - tailBytesTarget, freshPcm.size)
                        } else {
                            freshPcm
                        }
                        onChunk(buildAnalyzedChunk(combined, captureRate, elapsed))
                    }
                }
            }
            if (activeRecorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                activeRecorder.stop()
            }
        } catch (_: Exception) {
            // خروج تمیز از حلقه ضبط
        } finally {
            activeRecorder.release()
        }
    }

    @SuppressLint("MissingPermission")
    fun streamMicCaptureChunks(
        chunkDurationMs: Long = 2600L,
        overlapMs: Long = 350L,
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onChunk: (CapturedAudioChunk) -> Unit
    ) {
        val rawMinBuf = AudioRecord.getMinBufferSize(
            targetSampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val minBuf = if (rawMinBuf > 0) rawMinBuf else 4096

        var recorder: AudioRecord? = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 4
            )
        } catch (_: Exception) {
            null
        }
        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder?.release()
            recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    targetSampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 4
                )
            } catch (_: Exception) {
                null
            }
        }

        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder?.release()
            return
        }

        val buffer = ByteArray(minBuf)
        val pcmStream = ByteArrayOutputStream()
        val tailBytesTarget = (((targetSampleRate * 2L * overlapMs) / 1000L).toInt() and -2).coerceAtLeast(0)
        var overlapTail = ByteArray(0)
        var chunkStartMs = System.currentTimeMillis()

        try {
            recorder.startRecording()
            while (shouldContinue()) {
                val read = recorder.read(buffer, 0, buffer.size)
                if (isPaused()) {
                    pcmStream.reset()
                    overlapTail = ByteArray(0)
                    chunkStartMs = System.currentTimeMillis()
                    continue
                }
                if (read > 0) {
                    pcmStream.write(buffer, 0, read)
                }
                val elapsed = System.currentTimeMillis() - chunkStartMs
                if (elapsed >= chunkDurationMs) {
                    val freshPcm = pcmStream.toByteArray()
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    if (freshPcm.isNotEmpty()) {
                        val combined = if (overlapTail.isNotEmpty()) overlapTail + freshPcm else freshPcm
                        overlapTail = if (tailBytesTarget > 0 && freshPcm.size > tailBytesTarget) {
                            freshPcm.copyOfRange(freshPcm.size - tailBytesTarget, freshPcm.size)
                        } else {
                            freshPcm
                        }
                        onChunk(buildAnalyzedChunk(combined, targetSampleRate, elapsed))
                    }
                }
            }
            if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                recorder.stop()
            }
        } catch (_: Exception) {
            // خروج تمیز
        } finally {
            recorder.release()
        }
    }

    @SuppressLint("MissingPermission")
    fun recordMicLoopWav(
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onTickSec: (Int) -> Unit
    ): ByteArray? {
        val rawMinBuf = AudioRecord.getMinBufferSize(
            targetSampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val minBuf = if (rawMinBuf > 0) rawMinBuf else 4096

        val recorder = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 2
            )
        } catch (_: Exception) {
            null
        } ?: return null

        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            return null
        }

        val pcmStream = ByteArrayOutputStream()
        val buffer = ByteArray(minBuf)
        var lastSec = -1
        var activeMs = 0L
        var lastTick = System.currentTimeMillis()

        return try {
            recorder.startRecording()
            while (shouldContinue()) {
                val now = System.currentTimeMillis()
                val delta = now - lastTick
                lastTick = now

                val read = recorder.read(buffer, 0, buffer.size)
                if (!isPaused() && read > 0) {
                    pcmStream.write(buffer, 0, read)
                    activeMs += delta
                    val sec = (activeMs / 1000L).toInt()
                    if (sec != lastSec) {
                        lastSec = sec
                        onTickSec(sec)
                    }
                }
            }
            if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                recorder.stop()
            }
            val pcmBytes = pcmStream.toByteArray()
            if (pcmBytes.isEmpty()) null else wrapPcmAsWav(pcmBytes, targetSampleRate, 1, 16)
        } catch (_: Exception) {
            null
        } finally {
            recorder.release()
        }
    }

    private fun buildAnalyzedChunk(rawPcm: ByteArray, captureRate: Int, durationMs: Long): CapturedAudioChunk {
        val outPcm = resamplePcm16(rawPcm, captureRate, targetSampleRate)
        val outRate = targetSampleRate
        val sampleCount = outPcm.size / 2
        val frameSamples = (outRate / 50).coerceAtLeast(160) // 20ms frame
        var sumSq = 0.0
        var peak = 0
        var frameSumSq = 0.0
        var frameCount = 0
        var activeFrames = 0

        for (i in 0 until sampleCount) {
            val low = outPcm[i * 2].toInt() and 0xFF
            val high = outPcm[i * 2 + 1].toInt()
            val sample = (high shl 8) or low
            val mag = abs(sample)
            if (mag > peak) peak = mag
            val sq = sample.toDouble() * sample.toDouble()
            sumSq += sq
            frameSumSq += sq
            frameCount++
            if (frameCount >= frameSamples) {
                val frameRms = sqrt(frameSumSq / frameCount)
                if (frameRms >= 55.0) {
                    activeFrames++
                }
                frameSumSq = 0.0
                frameCount = 0
            }
        }

        val rms = if (sampleCount > 0) sqrt(sumSq / sampleCount) else 0.0
        val isLikelySpeech = activeFrames >= 2 && (rms >= 42.0 || peak >= 220)
        // تقویت ملایم صدای کم‌حجم ویدیوها برای تشخیص دقیق‌تر بدون اعوجاج
        val finalPcm = if (isLikelySpeech && peak in 160..12000) {
            val gain = (18000f / peak.toFloat()).coerceIn(1.0f, 6.0f)
            applyGainPcm16(outPcm, gain)
        } else {
            outPcm
        }

        return CapturedAudioChunk(
            wavBytes = wrapPcmAsWav(finalPcm, outRate, 1, 16),
            rms = rms,
            peak = peak,
            isDigitalSilence = peak == 0,
            isLikelySpeech = isLikelySpeech,
            durationMs = durationMs
        )
    }

    private fun resamplePcm16(pcm: ByteArray, srcRate: Int, dstRate: Int): ByteArray {
        if (srcRate == dstRate || pcm.size < 4) return pcm
        if (srcRate == 48000 && dstRate == 16000) return downsamplePcm16BoxFilter(pcm, 3)

        val srcSamples = pcm.size / 2
        val dstSamples = ((srcSamples.toLong() * dstRate) / srcRate).toInt().coerceAtLeast(1)
        val out = ByteArray(dstSamples * 2)
        for (i in 0 until dstSamples) {
            val srcPos = (i.toDouble() * srcRate.toDouble()) / dstRate.toDouble()
            val idx0 = srcPos.toInt().coerceIn(0, srcSamples - 1)
            val idx1 = (idx0 + 1).coerceIn(0, srcSamples - 1)
            val frac = srcPos - idx0
            val l0 = pcm[idx0 * 2].toInt() and 0xFF
            val h0 = pcm[idx0 * 2 + 1].toInt()
            val s0 = (h0 shl 8) or l0
            val l1 = pcm[idx1 * 2].toInt() and 0xFF
            val h1 = pcm[idx1 * 2 + 1].toInt()
            val s1 = (h1 shl 8) or l1
            val interp = (s0 + (s1 - s0) * frac).toInt().coerceIn(-32768, 32767)
            out[i * 2] = (interp and 0xFF).toByte()
            out[i * 2 + 1] = ((interp shr 8) and 0xFF).toByte()
        }
        return out
    }

    private fun downsamplePcm16BoxFilter(pcm: ByteArray, factor: Int): ByteArray {
        if (factor <= 1) return pcm
        val totalSamples = pcm.size / 2
        val out = ByteArrayOutputStream((pcm.size / factor) + 4)
        var i = 0
        while (i + factor <= totalSamples) {
            var sum = 0
            for (k in 0 until factor) {
                val idx = (i + k) * 2
                val low = pcm[idx].toInt() and 0xFF
                val high = pcm[idx + 1].toInt()
                sum += (high shl 8) or low
            }
            val avg = (sum / factor).coerceIn(-32768, 32767)
            out.write(avg and 0xFF)
            out.write((avg shr 8) and 0xFF)
            i += factor
        }
        return out.toByteArray()
    }

    private fun applyGainPcm16(pcm: ByteArray, gain: Float): ByteArray {
        val sampleCount = pcm.size / 2
        val out = ByteArray(sampleCount * 2)
        for (i in 0 until sampleCount) {
            val low = pcm[i * 2].toInt() and 0xFF
            val high = pcm[i * 2 + 1].toInt()
            val sample = (high shl 8) or low
            val boosted = (sample * gain).toInt().coerceIn(-32000, 32000)
            out[i * 2] = (boosted and 0xFF).toByte()
            out[i * 2 + 1] = ((boosted shr 8) and 0xFF).toByte()
        }
        return out
    }

    private fun wrapPcmAsWav(pcm: ByteArray, sampleRate: Int, channels: Int, bits: Int): ByteArray {
        val evenSize = pcm.size and -2
        val safePcm = if (evenSize == pcm.size) pcm else pcm.copyOfRange(0, evenSize)
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        val byteRate = sampleRate * channels * bits / 8
        header.put("RIFF".toByteArray())
        header.putInt(36 + safePcm.size)
        header.put("WAVE".toByteArray())
        header.put("fmt ".toByteArray())
        header.putInt(16)
        header.putShort(1)
        header.putShort(channels.toShort())
        header.putInt(sampleRate)
        header.putInt(byteRate)
        header.putShort((channels * bits / 8).toShort())
        header.putShort(bits.toShort())
        header.put("data".toByteArray())
        header.putInt(safePcm.size)
        return header.array() + safePcm
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/floatinglingua/app/GeminiTranslatorClient.kt',
    label: 'GeminiTranslatorClient.kt',
    language: 'kotlin',
    description:
      'ارسال صوت ویدیو به Gemini API برای تشخیص خودکار زبان، نوشتار اسپانیایی و ترجمه همزمان فارسی',
    content: `package com.floatinglingua.app

import android.util.Base64
import okhttp3.ConnectionPool
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

data class BilingualCaption(
    val detectedLanguage: String,
    val spanish: String,
    val persian: String,
    val heardText: String = ""
)

sealed class TranslationOutcome {
    data class Success(val caption: BilingualCaption) : TranslationOutcome()
    object NoSpeech : TranslationOutcome()
    data class Error(val message: String) : TranslationOutcome()
}

data class WordMeaningInfo(
    val word: String,
    val partOfSpeech: String,
    val meaningPersian: String,
    val spanishEquivalent: String,
    val contextNote: String
)

sealed class WordLookupOutcome {
    data class Success(val info: WordMeaningInfo) : WordLookupOutcome()
    data class Error(val message: String) : WordLookupOutcome()
}

class GeminiTranslatorClient(
    private val apiKey: String,
    private val backendUrlProvider: () -> String = { "" }
) {
    interface LiveStreamListener {
        fun onReady()
        fun onInterim(text: String)
        fun onCaption(caption: BilingualCaption)
        fun onError(message: String)
        fun onClosed(isError: Boolean)
    }

    private val wordCache = ConcurrentHashMap<String, WordMeaningInfo>()

    private val client = OkHttpClient.Builder()
        .connectionPool(ConnectionPool(4, 30, TimeUnit.SECONDS))
        .connectTimeout(5, TimeUnit.SECONDS)
        .writeTimeout(8, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .build()

    private val wsClient = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val modelOrder = listOf("gemini-3.1-flash-lite", "gemini-4-hydrogen")

    fun hasBackendUrl(): Boolean {
        val baseUrl = backendUrlProvider().trim().trim('"', '\\'').trimEnd('/')
        return (baseUrl.startsWith("http://") || baseUrl.startsWith("https://")) && !baseUrl.contains("ais-dev-")
    }

    fun openLiveTranslateSocket(listener: LiveStreamListener): WebSocket? {
        val baseUrl = backendUrlProvider().trim().trim('"', '\\'').trimEnd('/')
        if ((!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) || baseUrl.contains("ais-dev-")) {
            return null
        }
        val wsUrl = when {
            baseUrl.startsWith("https://") -> "wss://" + baseUrl.removePrefix("https://") + "/ws/live-translate"
            else -> "ws://" + baseUrl.removePrefix("http://") + "/ws/live-translate"
        }
        val request = Request.Builder().url(wsUrl).build()
        return wsClient.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val json = JSONObject(text)
                    when (json.optString("type")) {
                        "ready" -> listener.onReady()
                        "interim" -> {
                            val interimText = json.optString("text", "").trim()
                            if (interimText.isNotEmpty()) listener.onInterim(interimText)
                        }
                        "caption" -> {
                            val detected = json.optString("detectedLanguage", "خودکار").trim()
                            val es = json.optString("spanish", "").trim()
                            val fa = json.optString("persian", "").trim()
                            val heard = json.optString("heardText", "").trim()
                            if (es.isNotBlank() && fa.isNotBlank()) {
                                listener.onCaption(BilingualCaption(detected, es, fa, heard))
                            }
                        }
                        "error" -> {
                            listener.onError(json.optString("message", "خطا در اتصال زنده"))
                        }
                    }
                } catch (_: Exception) {
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                listener.onClosed(code != 1000)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val msg = t.localizedMessage ?: "قطع ارتباط با سرور ترجمه زنده"
                listener.onError(msg)
                listener.onClosed(true)
            }
        })
    }

    fun checkBackendHealth(rawUrl: String): Pair<Boolean, String> {
        val baseUrl = rawUrl.trim().trim('"', '\\'').trimEnd('/')
        if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
            return false to "آدرس سرور باید با https:// شروع شود"
        }
        if (baseUrl.contains("ais-dev-")) {
            return false to "لینک ais-dev فقط در مرورگر کار می‌کند؛ باید برنامه را Deploy کنید"
        }
        val request = Request.Builder()
            .url("\$baseUrl/api/health")
            .get()
            .build()
        return try {
            client.newCall(request).execute().use { response ->
                val raw = response.body?.string() ?: ""
                val contentType = response.header("Content-Type") ?: ""
                if (contentType.contains("text/html", ignoreCase = true) || raw.trimStart().startsWith("<")) {
                    return@use false to "این لینک عمومی نیست یا هنوز Deploy نشده است (کد \${response.code})"
                }
                if (!response.isSuccessful) {
                    return@use false to "پاسخ نامعتبر از سرور (\${response.code})"
                }
                val json = JSONObject(raw)
                val ok = json.optBoolean("ok", false)
                val hasKey = json.optBoolean("hasKey", false)
                when {
                    ok && hasKey -> true to "متصل شد! سرور فعال و آماده ترجمه بدون کلید است"
                    ok && !hasKey -> false to "سرور روشن است اما کلید GEMINI_API_KEY در Settings > Secrets تنظیم نشده"
                    else -> false to "سرور آماده نیست"
                }
            }
        } catch (e: Exception) {
            false to "خطا در اتصال به سرور: \${e.localizedMessage ?: "بررسی اینترنت"}"
        }
    }

    fun transcribeAndTranslate(
        audioBytes: ByteArray,
        mimeType: String = "audio/wav",
        previousContext: String = "",
        preferLiveEndpoint: Boolean = false
    ): TranslationOutcome {
        if (audioBytes.size > 14 * 1024 * 1024) {
            return TranslationOutcome.Error("حجم فایل صوتی باید کمتر از ۱۴ مگابایت باشد")
        }

        val normalizedMime = mimeType.substringBefore(';').trim().lowercase().let {
            when (it) {
                "audio/mpeg", "audio/x-mpeg" -> "audio/mp3"
                "audio/x-m4a", "audio/m4a" -> "audio/mp4"
                "audio/x-wav", "audio/vnd.wave" -> "audio/wav"
                else -> it.ifBlank { "audio/wav" }
            }
        }
        val base64Audio = Base64.encodeToString(audioBytes, Base64.NO_WRAP)

        val cleanBackendUrl = backendUrlProvider().trim().trim('"', '\\'').trimEnd('/')
        val cleanKey = apiKey
            .substringAfter("GEMINI_API_KEY=", apiKey)
            .replace("\\\"", "")
            .replace("'", "")
            .replace("\\u0060", "")
            .replace(Regex("\\\\s+"), "")
        val hasValidKey = cleanKey.isNotBlank() && cleanKey != "YOUR_GEMINI_API_KEY"

        var backendError: String? = null
        if (cleanBackendUrl.startsWith("http://") || cleanBackendUrl.startsWith("https://")) {
            when (val proxyResult = transcribeViaBackend(cleanBackendUrl, base64Audio, normalizedMime, previousContext, preferLiveEndpoint)) {
                is TranslationOutcome.Success -> return proxyResult
                is TranslationOutcome.NoSpeech -> return TranslationOutcome.NoSpeech
                is TranslationOutcome.Error -> backendError = proxyResult.message
            }
        }

        if (backendError != null && (backendError.contains("429") || backendError.contains("سقف") || backendError.contains("Deploy"))) {
            return TranslationOutcome.Error(backendError)
        }

        if (!hasValidKey) {
            return TranslationOutcome.Error(
                backendError
                    ?: "لینک سرور Deploy شده را در تب اول وارد کنید یا یک GEMINI_API_KEY معتبر در GitHub Secrets ثبت کنید"
            )
        }

        val contextNote = if (previousContext.isNotBlank()) {
            "\\nPrevious line shown: \\"\$previousContext\\". Keep translating all new spoken words in this clip; only omit if the entire clip is identical to that previous line."
        } else ""

        val prompt = """
            Listen carefully to this short video audio clip in ANY spoken language.
            STRICT ACCURACY & ANTI-HALLUCINATION RULES:
            1. First write ONLY the exact human speech words you clearly hear in "heardText" (in the original language). NEVER guess or invent greetings/filler.
            2. If there is only silence, background music, sound effects, noise, or unintelligible mumble, return:
            {"hasSpeech": false, "heardText": "", "detectedLanguage": "بدون گفتار", "spanish": "", "persian": ""}
            3. If clear human speech is heard, translate ONLY heardText accurately into concise Spanish (es-ES) and fluent Persian:
            {"hasSpeech": true, "heardText": "<exact words heard>", "detectedLanguage": "<spoken language name in Persian, e.g. انگلیسی, ژاپنی, فرانسوی, عربی, اسپانیایی>", "spanish": "<concise natural Spanish>", "persian": "<concise fluent Persian>"}.\$contextNote
        """.trimIndent()

        var lastError = backendError ?: "خطا در ارتباط با هوش مصنوعی"
        for (model in modelOrder) {
            val bodyJson = JSONObject().apply {
                put("contents", JSONArray().put(JSONObject().apply {
                    put("parts", JSONArray().apply {
                        put(JSONObject().apply {
                            put("inlineData", JSONObject().apply {
                                put("mimeType", normalizedMime)
                                put("data", base64Audio)
                            })
                        })
                        put(JSONObject().put("text", prompt))
                    })
                }))
                put("generationConfig", JSONObject().apply {
                    put("responseMimeType", "application/json")
                    if (model == "gemini-4-hydrogen") {
                        put("thinkingConfig", JSONObject().put("thinkingLevel", "LOW"))
                    } else {
                        put("temperature", 0.0)
                        put("thinkingConfig", JSONObject().put("thinkingLevel", "MINIMAL"))
                    }
                })
            }

            val endpoint =
                "https://generativelanguage.googleapis.com/v1beta/models/\$model:generateContent?key=\$cleanKey"
            val request = Request.Builder()
                .url(endpoint)
                .post(bodyJson.toString().toRequestBody("application/json".toMediaType()))
                .build()

            try {
                client.newCall(request).execute().use { response ->
                    val raw = response.body?.string() ?: ""
                    if (!response.isSuccessful) {
                        val errObj = try {
                            JSONObject(raw).optJSONObject("error")
                        } catch (_: Exception) {
                            null
                        }
                        val errStatus = errObj?.optString("status", "") ?: ""
                        val errMsg = errObj?.optString("message", "") ?: ""
                        val lower = "\$errStatus \$errMsg".lowercase()

                        if (lower.contains("location is not supported")) {
                            return TranslationOutcome.Error(
                                backendError ?: "دسترسی مستقیم به Gemini از این IP مجاز نیست؛ VPN یا سرور Deploy شده را فعال کنید"
                            )
                        }

                        val isKeyProblem = lower.contains("api key") ||
                            lower.contains("api_key_invalid") ||
                            lower.contains("permission_denied") ||
                            lower.contains("blocked") ||
                            response.code == 401 ||
                            (response.code == 403 && !lower.contains("model"))

                        if (isKeyProblem) {
                            if (backendError != null) {
                                return TranslationOutcome.Error(backendError)
                            }
                            val hint = errMsg.take(80).ifBlank { "کلید منقضی یا محدود شده" }
                            return TranslationOutcome.Error("کلید Gemini نامعتبر یا محدود شده است (\${response.code}): \$hint")
                        }

                        if (response.code == 404 || response.code == 400) {
                            lastError = "مدل \$model پشتیبانی نشد (\${response.code})"
                            return@use
                        }

                        if (response.code == 429) {
                            return TranslationOutcome.Error("سقف درخواست Gemini موقتاً پر شد (429)")
                        }

                        lastError = "خطای سرور ترجمه (\${response.code})"
                        return@use
                    }

                    val root = JSONObject(raw)
                    val rawText = root.getJSONArray("candidates")
                        .getJSONObject(0)
                        .getJSONObject("content")
                        .getJSONArray("parts")
                        .getJSONObject(0)
                        .getString("text")
                    val startIdx = rawText.indexOf('{')
                    val endIdx = rawText.lastIndexOf('}')
                    val jsonBody = if (startIdx >= 0 && endIdx >= startIdx) {
                        rawText.substring(startIdx, endIdx + 1)
                    } else {
                        rawText
                    }
                    val parsed = JSONObject(jsonBody)
                    val hasSpeech = parsed.optBoolean("hasSpeech", true)
                    val heardText = parsed.optString("heardText", "").trim()
                    val detected = parsed.optString("detectedLanguage", "خودکار").trim()
                    val spanish = parsed.optString("spanish", "").trim()
                    val persian = parsed.optString("persian", "").trim()

                    if (!hasSpeech || detected.contains("بدون گفتار") || heardText.isEmpty() || spanish.isBlank() || persian.isBlank()) {
                        return TranslationOutcome.NoSpeech
                    }

                    return TranslationOutcome.Success(
                        BilingualCaption(
                            detectedLanguage = detected,
                            spanish = spanish,
                            persian = persian,
                            heardText = heardText
                        )
                    )
                }
            } catch (_: Exception) {
                lastError = "خطا در اتصال اینترنت یا پردازش پاسخ"
            }
        }
        return TranslationOutcome.Error(lastError)
    }

    private fun transcribeViaBackend(
        baseUrl: String,
        base64Audio: String,
        mimeType: String,
        previousContext: String,
        preferLiveEndpoint: Boolean
    ): TranslationOutcome {
        if (preferLiveEndpoint) {
            val livePayload = JSONObject().apply {
                put("audioBase64", base64Audio)
                put("mimeType", mimeType)
                put("sourceHint", "AndroidLive")
                if (previousContext.isNotBlank()) {
                    put("previousTranscript", previousContext)
                }
            }
            val liveReq = Request.Builder()
                .url("\$baseUrl/api/live-caption")
                .post(livePayload.toString().toRequestBody("application/json".toMediaType()))
                .build()

            try {
                client.newCall(liveReq).execute().use { response ->
                    val raw = response.body?.string() ?: ""
                    val contentType = response.header("Content-Type") ?: ""
                    if (response.code == 404) {
                        // اگر سرور قدیمی‌تر باشد به مسیر transcribe-translate می‌رود
                    } else if (contentType.contains("text/html", ignoreCase = true) || raw.trimStart().startsWith("<")) {
                        return TranslationOutcome.Error(
                            "لینک سرور عمومی نیست یا هنوز Deploy نشده است (\${response.code})"
                        )
                    } else if (response.isSuccessful) {
                        val json = JSONObject(raw)
                        val hasSpeech = json.optBoolean("hasSpeech", false)
                        val heard = json.optString("heardText", "").trim()
                        val detected = json.optString("detectedLanguage", "خودکار").trim()
                        val es = json.optString("spanish", "").trim()
                        val fa = json.optString("persian", "").trim()
                        return if (!hasSpeech || detected.contains("بدون گفتار") || heard.isEmpty() || es.isBlank() || fa.isBlank()) {
                            TranslationOutcome.NoSpeech
                        } else {
                            TranslationOutcome.Success(BilingualCaption(detected, es, fa, heard))
                        }
                    } else if (response.code == 429) {
                        return TranslationOutcome.Error("سقف درخواست موقتاً پر شد (429)")
                    } else {
                        val serverErr = try { JSONObject(raw).optString("error", "") } catch (_: Exception) { "" }
                        return TranslationOutcome.Error(serverErr.ifBlank { "خطای سرور ترجمه (\${response.code})" })
                    }
                }
            } catch (_: Exception) {
                return TranslationOutcome.Error("اتصال به سرور برنامه برقرار نشد")
            }
        }

        val payload = JSONObject().apply {
            put("audioBase64", base64Audio)
            put("mimeType", mimeType)
            put("sourceHint", "Android")
            if (previousContext.isNotBlank()) {
                put("previousSpanish", previousContext)
            }
        }
        val request = Request.Builder()
            .url("\$baseUrl/api/transcribe-translate")
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()

        return try {
            client.newCall(request).execute().use { response ->
                val raw = response.body?.string() ?: ""
                val contentType = response.header("Content-Type") ?: ""
                if (contentType.contains("text/html", ignoreCase = true) || raw.trimStart().startsWith("<")) {
                    return@use TranslationOutcome.Error(
                        "لینک سرور عمومی نیست یا هنوز Deploy نشده است (\${response.code})"
                    )
                }
                if (!response.isSuccessful) {
                    val serverErr = try {
                        JSONObject(raw).optString("error", "")
                    } catch (_: Exception) {
                        ""
                    }
                    return@use TranslationOutcome.Error(
                        serverErr.ifBlank { "خطای سرور ترجمه (\${response.code})" }
                    )
                }

                val root = JSONObject(raw)
                val detected = root.optString("detectedLanguage", "خودکار").trim()
                if (detected.contains("بدون گفتار")) {
                    return@use TranslationOutcome.NoSpeech
                }
                val segments = root.optJSONArray("segments")
                val spanishList = mutableListOf<String>()
                val persianList = mutableListOf<String>()

                if (segments != null) {
                    for (i in 0 until segments.length()) {
                        val seg = segments.optJSONObject(i) ?: continue
                        val es = seg.optString("spanish", "").trim()
                        val fa = seg.optString("persian", "").trim()
                        if (es.isNotEmpty() && fa.isNotEmpty()) {
                            spanishList.add(es)
                            persianList.add(fa)
                        }
                    }
                }

                val spanishText = spanishList.joinToString("\\n").ifBlank { root.optString("spanish", "").trim() }
                val persianText = persianList.joinToString("\\n").ifBlank { root.optString("persian", "").trim() }

                if (spanishText.isBlank() || persianText.isBlank()) {
                    return@use TranslationOutcome.NoSpeech
                }

                TranslationOutcome.Success(
                    BilingualCaption(
                        detectedLanguage = detected,
                        spanish = spanishText,
                        persian = persianText
                    )
                )
            }
        } catch (_: Exception) {
            TranslationOutcome.Error("اتصال به سرور برنامه برقرار نشد")
        }
    }

    fun lookupWordMeaning(
        word: String,
        sentence: String,
        isSpanish: Boolean
    ): WordLookupOutcome {
        val cleanWord = word.trim()
        if (cleanWord.isEmpty()) return WordLookupOutcome.Error("کلمه معتبری انتخاب نشد")

        val cacheKey = "\${if (isSpanish) "es" else "fa"}:\${cleanWord.lowercase()}:\${sentence.take(80)}"
        wordCache[cacheKey]?.let { return WordLookupOutcome.Success(it) }

        val cleanBackendUrl = backendUrlProvider().trim().trim('"', '\\'').trimEnd('/')
        if (cleanBackendUrl.startsWith("http://") || cleanBackendUrl.startsWith("https://")) {
            val payload = JSONObject().apply {
                put("word", cleanWord)
                put("sentence", sentence.take(400))
                put("isSpanish", isSpanish)
            }
            val request = Request.Builder()
                .url("\$cleanBackendUrl/api/word-meaning")
                .post(payload.toString().toRequestBody("application/json".toMediaType()))
                .build()
            try {
                client.newCall(request).execute().use { response ->
                    val raw = response.body?.string() ?: ""
                    if (response.isSuccessful && !raw.trimStart().startsWith("<")) {
                        val json = JSONObject(raw)
                        val meaning = json.optString("meaningPersian", "").trim()
                        if (meaning.isNotEmpty()) {
                            val info = WordMeaningInfo(
                                word = json.optString("word", cleanWord),
                                partOfSpeech = json.optString("partOfSpeech", "واژه"),
                                meaningPersian = meaning,
                                spanishEquivalent = json.optString("spanishEquivalent", if (isSpanish) cleanWord else ""),
                                contextNote = json.optString("contextNote", "")
                            )
                            wordCache[cacheKey] = info
                            return WordLookupOutcome.Success(info)
                        }
                    }
                }
            } catch (_: Exception) {
                // اگر سرور در دسترس نبود، از کلید مستقیم یا واژه‌نامه داخلی استفاده می‌شود
            }
        }

        val cleanKey = apiKey
            .substringAfter("GEMINI_API_KEY=", apiKey)
            .replace("\\\"", "")
            .replace("'", "")
            .replace("\\u0060", "")
            .replace(Regex("\\\\s+"), "")
        val hasValidKey = cleanKey.isNotBlank() && cleanKey != "YOUR_GEMINI_API_KEY"

        if (hasValidKey) {
            val prompt = """
                Explain the word "\$cleanWord" (\${if (isSpanish) "Spanish word" else "Persian word in bilingual text"}) for a Persian-speaking user.
                Context sentence: "\${sentence.take(300)}"
                Return strict JSON:
                {"word":"\$cleanWord","partOfSpeech":"<Persian grammatical role>","meaningPersian":"<clear Persian meaning>","spanishEquivalent":"<Spanish base form or equivalent>","contextNote":"<1 short Persian sentence about its meaning in this context>"}
            """.trimIndent()

            for (model in modelOrder) {
                val bodyJson = JSONObject().apply {
                    put("contents", JSONArray().put(JSONObject().apply {
                        put("parts", JSONArray().put(JSONObject().put("text", prompt)))
                    }))
                    put("generationConfig", JSONObject().apply {
                        put("responseMimeType", "application/json")
                        if (model == "gemini-4-hydrogen") {
                            put("thinkingConfig", JSONObject().put("thinkingLevel", "LOW"))
                        } else {
                            put("temperature", 0.0)
                            put("thinkingConfig", JSONObject().put("thinkingLevel", "MINIMAL"))
                        }
                    })
                }
                val request = Request.Builder()
                    .url("https://generativelanguage.googleapis.com/v1beta/models/\$model:generateContent?key=\$cleanKey")
                    .post(bodyJson.toString().toRequestBody("application/json".toMediaType()))
                    .build()
                try {
                    client.newCall(request).execute().use { response ->
                        if (!response.isSuccessful) return@use
                        val raw = response.body?.string() ?: ""
                        val rawText = JSONObject(raw).getJSONArray("candidates")
                            .getJSONObject(0)
                            .getJSONObject("content")
                            .getJSONArray("parts")
                            .getJSONObject(0)
                            .getString("text")
                        val startIdx = rawText.indexOf('{')
                        val endIdx = rawText.lastIndexOf('}')
                        val jsonBody = if (startIdx >= 0 && endIdx >= startIdx) {
                            rawText.substring(startIdx, endIdx + 1)
                        } else {
                            rawText
                        }
                        val parsed = JSONObject(jsonBody)
                        val meaning = parsed.optString("meaningPersian", "").trim()
                        if (meaning.isNotEmpty()) {
                            val info = WordMeaningInfo(
                                word = parsed.optString("word", cleanWord),
                                partOfSpeech = parsed.optString("partOfSpeech", "واژه"),
                                meaningPersian = meaning,
                                spanishEquivalent = parsed.optString("spanishEquivalent", if (isSpanish) cleanWord else ""),
                                contextNote = parsed.optString("contextNote", "")
                            )
                            wordCache[cacheKey] = info
                            return WordLookupOutcome.Success(info)
                        }
                    }
                } catch (_: Exception) {
                    // امتحان مدل بعدی
                }
            }
        }

        offlineGlossaryLookup(cleanWord)?.let {
            wordCache[cacheKey] = it
            return WordLookupOutcome.Success(it)
        }

        return WordLookupOutcome.Error("اتصال به سرور ترجمه برقرار نشد. اینترنت یا آدرس سرور را بررسی کنید.")
    }

    private fun offlineGlossaryLookup(word: String): WordMeaningInfo? {
        return when (word.lowercase()) {
            "buenas" -> WordMeaningInfo(word, "صفت", "خوب، خوش (در «Buenas tardes» یعنی عصر بخیر)", "buenas", "در عبارات سلام و احوال‌پرسی به کار می‌رود.")
            "tardes" -> WordMeaningInfo(word, "اسم جمع", "عصر، بعدازظهر", "tardes", "در ترکیب «Buenas tardes» یعنی عصر بخیر.")
            "café", "cafe" -> WordMeaningInfo(word, "اسم مذکر", "قهوه", "café", "در «café con leche» به معنی قهوه با شیر است.")
            "leche" -> WordMeaningInfo(word, "اسم مؤنث", "شیر", "leche", "در اسپانیایی به صورت «la leche» می‌آید.")
            "viajar" -> WordMeaningInfo(word, "فعل (مصدر)", "سفر کردن", "viajar", "مصدر فعل برای سفر کردن.")
            "subtítulos" -> WordMeaningInfo(word, "اسم جمع", "زیرنویس‌ها", "subtítulos", "مفرد آن «subtítulo» است.")
            "aprender" -> WordMeaningInfo(word, "فعل (مصدر)", "یاد گرفتن، آموختن", "aprender", "مصدر پرکاربرد به معنی یادگیری.")
            "idiomas" -> WordMeaningInfo(word, "اسم جمع", "زبان‌ها", "idiomas", "اسم «el idioma» در اسپانیایی مذکر است.")
            "قهوه" -> WordMeaningInfo(word, "اسم", "نوشیدنی قهوه", "café", "معادل اسپانیایی: café")
            "شیر" -> WordMeaningInfo(word, "اسم", "شیر خوراکی", "leche", "معادل اسپانیایی: leche")
            "سفر" -> WordMeaningInfo(word, "اسم / مصدر", "مسافرت، سفر کردن", "viajar", "معادل اسپانیایی: viajar / viaje")
            "زیرنویس" -> WordMeaningInfo(word, "اسم", "زیرنویس ویدیو", "subtítulos", "معادل اسپانیایی: subtítulos")
            else -> null
        }
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/floatinglingua/app/TtsSpeaker.kt',
    label: 'TtsSpeaker.kt',
    language: 'kotlin',
    description:
      'موتور روخوانی تک‌صدای طبیعی اسپانیایی (لهجه اسپانیا es-ES) برای خواندن متن داخل پنجره شناور و آرشیو',
    content: `package com.floatinglingua.app

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

class TtsSpeaker(context: Context) : TextToSpeech.OnInitListener {
    private val tts = TextToSpeech(context.applicationContext, this)
    private var ready = false
    private var speechRate = 0.85f
    private var lockedCastilianVoice: Voice? = null
    private var queuedSentences: List<String> = emptyList()
    private var currentIndex = 0
    private var activeSessionId = 0L
    private var activeTag: String? = null
    @Volatile
    private var paused = false
    @Volatile
    private var speaking = false

    override fun onInit(status: Int) {
        ready = (status == TextToSpeech.SUCCESS)
        if (ready) {
            tts.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            val spainLocale = Locale("es", "ES")
            tts.language = spainLocale
            // قفل کردن یک صدای طبیعی و ثابت اسپانیایی (اسپانیا)
            lockedCastilianVoice = tts.voices
                ?.firstOrNull { it.locale == spainLocale && !it.isNetworkConnectionRequired && !it.name.contains("legacy", ignoreCase = true) }
                ?: tts.voices?.firstOrNull { it.locale == spainLocale }
            lockedCastilianVoice?.let { tts.voice = it }
            tts.setSpeechRate(speechRate)
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    val expectedPrefix = "es_castilian_\${activeSessionId}_"
                    if (utteranceId == null || !utteranceId.startsWith(expectedPrefix) || paused) return
                    currentIndex++
                    if (currentIndex < queuedSentences.size) {
                        speakCurrentChunk()
                    } else {
                        speaking = false
                        paused = false
                        activeTag = null
                    }
                }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    speaking = false
                }
            })
        }
    }

    fun setRate(rate: Float) {
        speechRate = rate.coerceIn(0.5f, 1.5f)
        if (ready) {
            tts.setSpeechRate(speechRate)
        }
    }

    fun speakSpanish(text: String, tag: String? = null) {
        if (!ready) return
        val chunks = text.split(Regex("(?<=[.!?\\\\n])\\\\s+|\\\\n+"))
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        if (chunks.isEmpty()) return

        activeSessionId++
        queuedSentences = chunks
        currentIndex = 0
        activeTag = tag
        paused = false
        speaking = true
        speakCurrentChunk()
    }

    private fun speakCurrentChunk() {
        val chunk = queuedSentences.getOrNull(currentIndex) ?: return
        lockedCastilianVoice?.let { tts.voice = it }
        tts.language = Locale("es", "ES")
        tts.setSpeechRate(speechRate)
        val uttId = "es_castilian_\${activeSessionId}_\$currentIndex"
        tts.speak(chunk, TextToSpeech.QUEUE_FLUSH, null, uttId)
    }

    fun isTagActive(tag: String): Boolean = speaking && activeTag == tag

    fun isTagPaused(tag: String): Boolean = speaking && paused && activeTag == tag

    fun togglePause(): Boolean {
        if (!speaking || queuedSentences.isEmpty()) return false
        if (!paused) {
            paused = true
            tts.stop()
        } else {
            paused = false
            currentIndex = currentIndex.coerceIn(0, queuedSentences.lastIndex)
            speakCurrentChunk()
        }
        return paused
    }

    fun stop() {
        activeSessionId++
        speaking = false
        paused = false
        activeTag = null
        tts.stop()
    }

    fun shutdown() {
        activeSessionId++
        tts.stop()
        tts.shutdown()
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/floatinglingua/app/TranscriptRepository.kt',
    label: 'TranscriptRepository.kt',
    language: 'kotlin',
    description: 'ذخیره‌سازی، جستجو و حذف متن‌های اسپانیایی و فارسی در حافظه داخلی گوشی',
    content: `package com.floatinglingua.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class SavedTranscriptItem(
    val id: String,
    val title: String,
    val spanish: String,
    val persian: String,
    val detectedLanguage: String,
    val createdAt: Long
)

class TranscriptRepository(context: Context) {
    private val prefs = context.getSharedPreferences("floating_lingua_archive", Context.MODE_PRIVATE)

    init {
        if (!prefs.getBoolean("seeded_v1", false)) {
            val seed = JSONArray().apply {
                put(JSONObject().apply {
                    put("id", "seed-1")
                    put("title", "گفتگوی روزمره کافه")
                    put("spanish", "Buenas tardes, ¿me pones un café con leche, por favor?")
                    put("persian", "عصر بخیر، لطفاً یک قهوه با شیر برای من می‌آورید؟")
                    put("detectedLanguage", "اسپانیایی")
                    put("createdAt", System.currentTimeMillis())
                })
                put(JSONObject().apply {
                    put("id", "seed-2")
                    put("title", "پادکست فناوری و سفر")
                    put("spanish", "Viajar con subtítulos en vivo te ayuda a aprender idiomas más rápido.")
                    put("persian", "سفر کردن همراه با زیرنویس زنده به شما کمک می‌کند زبان‌ها را سریع‌تر یاد بگیرید.")
                    put("detectedLanguage", "انگلیسی")
                    put("createdAt", System.currentTimeMillis() - 60000L)
                })
            }
            prefs.edit()
                .putString("items", seed.toString())
                .putBoolean("seeded_v1", true)
                .apply()
        }
    }

    fun getAllTranscripts(): List<SavedTranscriptItem> {
        val raw = prefs.getString("items", "[]") ?: "[]"
        val arr = JSONArray(raw)
        val list = mutableListOf<SavedTranscriptItem>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            list.add(
                SavedTranscriptItem(
                    id = obj.optString("id", i.toString()),
                    title = obj.optString("title", "زیرنویس ذخیره‌شده"),
                    spanish = obj.optString("spanish", ""),
                    persian = obj.optString("persian", ""),
                    detectedLanguage = obj.optString("detectedLanguage", "خودکار"),
                    createdAt = obj.optLong("createdAt", 0L)
                )
            )
        }
        return list
    }

    fun saveTranscript(
        title: String,
        spanish: String,
        persian: String,
        detectedLanguage: String
    ) {
        val current = JSONArray(prefs.getString("items", "[]") ?: "[]")
        val entry = JSONObject().apply {
            put("id", System.currentTimeMillis().toString())
            put("title", title)
            put("spanish", spanish)
            put("persian", persian)
            put("detectedLanguage", detectedLanguage)
            put("createdAt", System.currentTimeMillis())
        }
        val updated = JSONArray().put(entry)
        for (i in 0 until current.length()) {
            updated.put(current.getJSONObject(i))
        }
        prefs.edit().putString("items", updated.toString()).apply()
    }

    fun deleteTranscript(id: String) {
        val current = JSONArray(prefs.getString("items", "[]") ?: "[]")
        val updated = JSONArray()
        for (i in 0 until current.length()) {
            val obj = current.optJSONObject(i) ?: continue
            if (obj.optString("id") != id) {
                updated.put(obj)
            }
        }
        prefs.edit().putString("items", updated.toString()).apply()
    }
}
`,
  },
  {
    path: 'app/src/main/res/layout/floating_overlay_window.xml',
    label: 'floating_overlay_window.xml',
    language: 'xml',
    description:
      'چیدمان XML پنجره شناور تیره و نیمه‌شفاف برای WindowManager همراه با حباب جمع‌شونده و دکمه‌های کپی، ذخیره و روخوانی',
    content: `<?xml version="1.0" encoding="utf-8"?>
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="wrap_content"
    android:layout_height="wrap_content">

    <!-- حباب جمع‌شونده شناور -->
    <FrameLayout
        android:id="@+id/floating_bubble"
        android:layout_width="54dp"
        android:layout_height="54dp"
        android:background="@drawable/glass_overlay_bg"
        android:visibility="gone"
        android:clickable="true"
        android:focusable="true">

        <ImageView
            android:layout_width="38dp"
            android:layout_height="38dp"
            android:layout_gravity="center"
            android:scaleType="centerCrop"
            android:src="@drawable/app_logo" />
    </FrameLayout>

    <!-- پنجره شناور شیشه‌ای تیره روی ویدیو -->
    <LinearLayout
        android:id="@+id/floating_panel"
        android:layout_width="320dp"
        android:layout_height="wrap_content"
        android:orientation="vertical"
        android:background="@drawable/glass_overlay_bg"
        android:padding="12dp">

        <LinearLayout
            android:id="@+id/drag_handle"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center_vertical"
            android:orientation="horizontal"
            android:paddingBottom="8dp">

            <TextView
                android:id="@+id/tv_detected_lang"
                android:layout_width="0dp"
                android:layout_height="wrap_content"
                android:layout_weight="1"
                android:ellipsize="end"
                android:maxLines="1"
                android:text="در حال گوش دادن..."
                android:textColor="#38BDF8"
                android:textSize="12sp"
                android:textStyle="bold" />

            <ImageButton
                android:id="@+id/btn_minimize"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:layout_marginEnd="4dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="تبدیل به حباب"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_minimize"
                android:tint="#CBD5E1" />

            <ImageButton
                android:id="@+id/btn_close"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="بستن"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_close"
                android:tint="#F87171" />
        </LinearLayout>

        <ScrollView
            android:id="@+id/caption_scroll"
            android:layout_width="match_parent"
            android:layout_height="150dp">

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:orientation="vertical">

                <TextView
                    android:id="@+id/tv_spanish_caption"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:text="Esperando audio del video..."
                    android:textColor="#F8FAFC"
                    android:textDirection="ltr"
                    android:textIsSelectable="true"
                    android:textSize="14sp" />

                <View
                    android:layout_width="match_parent"
                    android:layout_height="1dp"
                    android:layout_marginVertical="8dp"
                    android:background="#26FFFFFF" />

                <TextView
                    android:id="@+id/tv_persian_caption"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:text="در انتظار صدای ویدیو..."
                    android:textColor="#BAE6FD"
                    android:textDirection="rtl"
                    android:textIsSelectable="true"
                    android:textSize="14sp" />
            </LinearLayout>
        </ScrollView>

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="10dp"
            android:gravity="center_vertical"
            android:layoutDirection="ltr"
            android:orientation="horizontal">

            <ImageButton
                android:id="@+id/btn_pause_translate"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:layout_marginEnd="4dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="توقف یا ادامه ترجمه"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_pause"
                android:tint="#FBBF24" />

            <ImageButton
                android:id="@+id/btn_clear_text"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:layout_marginEnd="4dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="حذف متن‌های پنجره"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_clear"
                android:tint="#FCA5A5" />

            <ImageButton
                android:id="@+id/btn_speak_es"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:layout_marginEnd="4dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="خواندن اسپانیایی"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_volume"
                android:tint="#38BDF8" />

            <ImageButton
                android:id="@+id/btn_copy"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:layout_marginEnd="4dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="کپی متن"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_copy"
                android:tint="#E2E8F0" />

            <ImageButton
                android:id="@+id/btn_save"
                android:layout_width="32dp"
                android:layout_height="32dp"
                android:background="@drawable/overlay_icon_btn_bg"
                android:contentDescription="ذخیره در برنامه"
                android:padding="7dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_bookmark"
                android:tint="#34D399" />

            <View
                android:layout_width="0dp"
                android:layout_height="1dp"
                android:layout_weight="1" />

            <ImageView
                android:id="@+id/resize_handle"
                android:layout_width="38dp"
                android:layout_height="36dp"
                android:contentDescription="تغییر اندازه پنجره"
                android:padding="8dp"
                android:scaleType="fitCenter"
                android:src="@drawable/ic_simple_resize"
                android:tint="#94A3B8" />
        </LinearLayout>
    </LinearLayout>
</FrameLayout>
`,
  },
  {
    path: 'app/src/main/res/layout/activity_main.xml',
    label: 'activity_main.xml',
    language: 'xml',
    description: 'چیدمان کامل ۳ تب اپ اندروید: پنجره شناور + تنظیمات، ضبط زنده و فایل صوتی، آرشیو ذخیره‌شده‌ها',
    content: `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="#090B10"
    android:orientation="vertical">

    <!-- هدر برنامه -->
    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:background="#0F141E"
        android:gravity="center_vertical"
        android:orientation="horizontal"
        android:padding="14dp">

        <ImageView
            android:layout_width="42dp"
            android:layout_height="42dp"
            android:layout_marginEnd="12dp"
            android:contentDescription="آیکون live idioma"
            android:scaleType="centerCrop"
            android:src="@drawable/app_logo" />

        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:orientation="vertical">

            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:text="live idioma"
                android:textColor="#F8FAFC"
                android:textSize="20sp"
                android:textStyle="bold" />

            <TextView
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:layout_marginTop="2dp"
                android:text="مترجم همزمان ویدیو و ضبط زنده به اسپانیایی و فارسی"
                android:textColor="#94A3B8"
                android:textSize="12sp" />
        </LinearLayout>
    </LinearLayout>

    <!-- محتوای تب‌ها -->
    <ScrollView
        android:layout_width="match_parent"
        android:layout_height="0dp"
        android:layout_weight="1"
        android:fillViewport="true">

        <LinearLayout
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:orientation="vertical"
            android:padding="16dp">

            <!-- تب ۱: پنجره شناور و تنظیمات -->
            <LinearLayout
                android:id="@+id/tab_overlay"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:orientation="vertical">

                <Button
                    android:id="@+id/btn_launch_floating"
                    android:layout_width="match_parent"
                    android:layout_height="52dp"
                    android:backgroundTint="#38BDF8"
                    android:text="شروع پنجره شناور روی سایر اپ‌ها"
                    android:textColor="#090B10"
                    android:textStyle="bold" />

                <TextView
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="10dp"
                    android:text="پس از زدن دکمه، مجوز نمایش روی سایر برنامه‌ها و ضبط صدای سیستم را تأیید کنید تا روی اینستاگرام و یوتیوب ظاهر شود."
                    android:textColor="#94A3B8"
                    android:textSize="12sp" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="18dp"
                    android:background="@drawable/glass_overlay_bg"
                    android:orientation="vertical"
                    android:padding="14dp">

                    <TextView
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:text="تنظیمات پنجره شناور و روخوانی اسپانیایی"
                        android:textColor="#F8FAFC"
                        android:textSize="14sp"
                        android:textStyle="bold" />

                    <TextView
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="12dp"
                        android:text="رنگ پس‌زمینه پنجره"
                        android:textColor="#CBD5E1"
                        android:textSize="12sp" />

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="8dp"
                        android:orientation="horizontal">

                        <Button
                            android:id="@+id/btn_color_dark"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_marginEnd="4dp"
                            android:layout_weight="1"
                            android:backgroundTint="#090B10"
                            android:text="تیره"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />

                        <Button
                            android:id="@+id/btn_color_slate"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_marginEnd="4dp"
                            android:layout_weight="1"
                            android:backgroundTint="#0F172A"
                            android:text="سرمه‌ای"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />

                        <Button
                            android:id="@+id/btn_color_indigo"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E1B4B"
                            android:text="نیلی"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />
                    </LinearLayout>

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="6dp"
                        android:orientation="horizontal">

                        <Button
                            android:id="@+id/btn_color_emerald"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_marginEnd="4dp"
                            android:layout_weight="1"
                            android:backgroundTint="#14261C"
                            android:text="سبز"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />

                        <Button
                            android:id="@+id/btn_color_purple"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_marginEnd="4dp"
                            android:layout_weight="1"
                            android:backgroundTint="#4C1D95"
                            android:text="بنفش"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />

                        <Button
                            android:id="@+id/btn_color_plum"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_weight="1"
                            android:backgroundTint="#2A1525"
                            android:text="زرشکی"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />
                    </LinearLayout>

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="14dp"
                        android:orientation="horizontal">

                        <TextView
                            android:layout_width="0dp"
                            android:layout_height="wrap_content"
                            android:layout_weight="1"
                            android:text="شفافیت پنجره"
                            android:textColor="#CBD5E1"
                            android:textSize="12sp" />

                        <TextView
                            android:id="@+id/tv_opacity_value"
                            android:layout_width="wrap_content"
                            android:layout_height="wrap_content"
                            android:text="82%"
                            android:textColor="#38BDF8"
                            android:textSize="12sp"
                            android:textStyle="bold" />
                    </LinearLayout>

                    <SeekBar
                        android:id="@+id/seek_opacity"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="4dp" />

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="12dp"
                        android:orientation="horizontal">

                        <TextView
                            android:layout_width="0dp"
                            android:layout_height="wrap_content"
                            android:layout_weight="1"
                            android:text="سرعت روخوانی اسپانیایی (es-ES)"
                            android:textColor="#CBD5E1"
                            android:textSize="12sp" />

                        <TextView
                            android:id="@+id/tv_speech_rate_value"
                            android:layout_width="wrap_content"
                            android:layout_height="wrap_content"
                            android:text="0.85x"
                            android:textColor="#38BDF8"
                            android:textSize="12sp"
                            android:textStyle="bold" />
                    </LinearLayout>

                    <SeekBar
                        android:id="@+id/seek_speech_rate"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="4dp" />

                    <TextView
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="14dp"
                        android:text="اندازه پنجره شناور"
                        android:textColor="#CBD5E1"
                        android:textSize="12sp" />

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="8dp"
                        android:orientation="horizontal">

                        <Button
                            android:id="@+id/btn_size_small"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_marginEnd="6dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E293B"
                            android:text="کوچک"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />

                        <Button
                            android:id="@+id/btn_size_medium"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_marginEnd="6dp"
                            android:layout_weight="1"
                            android:backgroundTint="#38BDF8"
                            android:text="متوسط"
                            android:textColor="#090B10"
                            android:textSize="11sp" />

                        <Button
                            android:id="@+id/btn_size_large"
                            android:layout_width="0dp"
                            android:layout_height="38dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E293B"
                            android:text="بزرگ"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />
                    </LinearLayout>

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="10dp"
                        android:orientation="horizontal">

                        <TextView
                            android:layout_width="0dp"
                            android:layout_height="wrap_content"
                            android:layout_weight="1"
                            android:text="عرض افقی پنجره"
                            android:textColor="#CBD5E1"
                            android:textSize="12sp" />

                        <TextView
                            android:id="@+id/tv_width_value"
                            android:layout_width="wrap_content"
                            android:layout_height="wrap_content"
                            android:text="320dp"
                            android:textColor="#38BDF8"
                            android:textSize="12sp"
                            android:textStyle="bold" />
                    </LinearLayout>

                    <SeekBar
                        android:id="@+id/seek_window_width"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="4dp" />

                    <TextView
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="14dp"
                        android:text="منبع ضبط صدای پنجره شناور (هدفون / اسپیکر)"
                        android:textColor="#CBD5E1"
                        android:textSize="12sp" />

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="8dp"
                        android:orientation="horizontal">

                        <Button
                            android:id="@+id/btn_source_playback"
                            android:layout_width="0dp"
                            android:layout_height="40dp"
                            android:layout_marginEnd="6dp"
                            android:layout_weight="1"
                            android:backgroundTint="#38BDF8"
                            android:text="صدای داخلی (هدفون)"
                            android:textColor="#090B10"
                            android:textSize="11sp"
                            android:textStyle="bold" />

                        <Button
                            android:id="@+id/btn_source_mic"
                            android:layout_width="0dp"
                            android:layout_height="40dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E293B"
                            android:text="میکروفون (اپ محدود)"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />
                    </LinearLayout>

                    <TextView
                        android:id="@+id/tv_source_hint"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="6dp"
                        android:text="حالت هدفون و اسپیکر: صدای داخلی ویدیوها بدون نویز محیط ضبط و ترجمه می‌شود"
                        android:textColor="#94A3B8"
                        android:textSize="11sp" />
                </LinearLayout>

                <!-- کارت اتصال بدون کلید به سرور برنامه -->
                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="14dp"
                    android:background="@drawable/glass_overlay_bg"
                    android:orientation="vertical"
                    android:padding="14dp">

                    <TextView
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:text="ترجمه بدون نیاز به کلید (اتصال به سرور برنامه)"
                        android:textColor="#F8FAFC"
                        android:textSize="13sp"
                        android:textStyle="bold" />

                    <TextView
                        android:id="@+id/tv_backend_status"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="6dp"
                        android:text="آدرس سرور Deploy شده را وارد کنید تا بدون کلید روی گوشی ترجمه شود"
                        android:textColor="#94A3B8"
                        android:textSize="11sp" />

                    <EditText
                        android:id="@+id/et_backend_url"
                        android:layout_width="match_parent"
                        android:layout_height="42dp"
                        android:layout_marginTop="10dp"
                        android:background="@drawable/glass_overlay_bg"
                        android:hint="https://your-deployed-app.run.app"
                        android:inputType="textUri"
                        android:paddingHorizontal="12dp"
                        android:textColor="#F8FAFC"
                        android:textColorHint="#64748B"
                        android:textDirection="ltr"
                        android:textSize="12sp" />

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="8dp"
                        android:orientation="horizontal">

                        <Button
                            android:id="@+id/btn_save_backend_url"
                            android:layout_width="0dp"
                            android:layout_height="40dp"
                            android:layout_marginEnd="6dp"
                            android:layout_weight="1"
                            android:backgroundTint="#0EA5E9"
                            android:text="ذخیره سرور"
                            android:textColor="#090B10"
                            android:textSize="12sp"
                            android:textStyle="bold" />

                        <Button
                            android:id="@+id/btn_test_backend_url"
                            android:layout_width="0dp"
                            android:layout_height="40dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E293B"
                            android:text="تست اتصال"
                            android:textColor="#38BDF8"
                            android:textSize="12sp"
                            android:textStyle="bold" />
                    </LinearLayout>
                </LinearLayout>
            </LinearLayout>

            <!-- تب ۲: ضبط زنده و فایل صوتی -->
            <LinearLayout
                android:id="@+id/tab_capture"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:orientation="vertical"
                android:visibility="gone">

                <TextView
                    android:id="@+id/tv_capture_status"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:background="@drawable/glass_overlay_bg"
                    android:padding="12dp"
                    android:text="آماده ضبط زنده از میکروفون یا انتخاب فایل صوتی"
                    android:textColor="#38BDF8"
                    android:textSize="13sp"
                    android:textStyle="bold" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="12dp"
                    android:orientation="horizontal">

                    <Button
                        android:id="@+id/btn_mic_record"
                        android:layout_width="0dp"
                        android:layout_height="48dp"
                        android:layout_marginEnd="8dp"
                        android:layout_weight="1"
                        android:backgroundTint="#38BDF8"
                        android:text="شروع ضبط زنده"
                        android:textColor="#090B10"
                        android:textStyle="bold" />

                    <Button
                        android:id="@+id/btn_mic_pause"
                        android:layout_width="wrap_content"
                        android:layout_height="48dp"
                        android:backgroundTint="#1E293B"
                        android:text="توقف موقت"
                        android:textColor="#FBBF24" />
                </LinearLayout>

                <Button
                    android:id="@+id/btn_pick_audio"
                    android:layout_width="match_parent"
                    android:layout_height="46dp"
                    android:layout_marginTop="8dp"
                    android:backgroundTint="#1E293B"
                    android:text="انتخاب فایل صوتی از حافظه گوشی"
                    android:textColor="#F8FAFC" />

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="16dp"
                    android:background="@drawable/glass_overlay_bg"
                    android:orientation="vertical"
                    android:padding="14dp">

                    <TextView
                        android:id="@+id/tv_capture_lang"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:text="زبان شناسایی‌شده: در انتظار"
                        android:textColor="#38BDF8"
                        android:textSize="12sp"
                        android:textStyle="bold" />

                    <TextView
                        android:id="@+id/tv_capture_spanish"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="10dp"
                        android:text="Aquí aparecerá la transcripción en español..."
                        android:textColor="#F8FAFC"
                        android:textDirection="ltr"
                        android:textIsSelectable="true"
                        android:textSize="15sp" />

                    <View
                        android:layout_width="match_parent"
                        android:layout_height="1dp"
                        android:layout_marginVertical="10dp"
                        android:background="#26FFFFFF" />

                    <TextView
                        android:id="@+id/tv_capture_persian"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:text="ترجمه فارسی این بخش اینجا نمایش داده می‌شود..."
                        android:textColor="#BAE6FD"
                        android:textDirection="rtl"
                        android:textIsSelectable="true"
                        android:textSize="15sp" />

                    <LinearLayout
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_marginTop="14dp"
                        android:orientation="horizontal">

                        <Button
                            android:id="@+id/btn_capture_speak"
                            android:layout_width="0dp"
                            android:layout_height="42dp"
                            android:layout_marginEnd="6dp"
                            android:layout_weight="1"
                            android:backgroundTint="#0EA5E9"
                            android:text="خواندن ES"
                            android:textColor="#090B10"
                            android:textSize="12sp"
                            android:textStyle="bold" />

                        <Button
                            android:id="@+id/btn_capture_copy"
                            android:layout_width="0dp"
                            android:layout_height="42dp"
                            android:layout_marginEnd="6dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E293B"
                            android:text="کپی"
                            android:textColor="#F8FAFC"
                            android:textSize="12sp" />

                        <Button
                            android:id="@+id/btn_capture_save"
                            android:layout_width="0dp"
                            android:layout_height="42dp"
                            android:layout_weight="1"
                            android:backgroundTint="#059669"
                            android:text="ذخیره"
                            android:textColor="#FFFFFF"
                            android:textSize="12sp"
                            android:textStyle="bold" />
                    </LinearLayout>
                </LinearLayout>
            </LinearLayout>

            <!-- تب ۳: آرشیو ذخیره‌شده‌ها -->
            <LinearLayout
                android:id="@+id/tab_archive"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:orientation="vertical"
                android:visibility="gone">

                <LinearLayout
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:gravity="center_vertical"
                    android:orientation="horizontal">

                    <EditText
                        android:id="@+id/et_archive_search"
                        android:layout_width="0dp"
                        android:layout_height="44dp"
                        android:layout_marginEnd="8dp"
                        android:layout_weight="1"
                        android:background="@drawable/glass_overlay_bg"
                        android:hint="جستجو در اسپانیایی یا فارسی..."
                        android:paddingHorizontal="12dp"
                        android:textColor="#F8FAFC"
                        android:textColorHint="#64748B"
                        android:textSize="13sp" />

                    <TextView
                        android:id="@+id/tv_archive_count"
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:text="0 مورد"
                        android:textColor="#38BDF8"
                        android:textSize="12sp"
                        android:textStyle="bold" />
                </LinearLayout>

                <TextView
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="8dp"
                    android:text="روی هر کلمه در متن‌های ذخیره‌شده بزنید تا معنی و تلفظ آن نمایش داده شود."
                    android:textColor="#94A3B8"
                    android:textSize="11sp" />

                <TextView
                    android:id="@+id/tv_archive_empty"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="24dp"
                    android:gravity="center"
                    android:text="هنوز موردی در آرشیو ذخیره نشده است."
                    android:textColor="#64748B"
                    android:textSize="13sp"
                    android:visibility="gone" />

                <LinearLayout
                    android:id="@+id/archive_list_container"
                    android:layout_width="match_parent"
                    android:layout_height="wrap_content"
                    android:layout_marginTop="12dp"
                    android:orientation="vertical" />
            </LinearLayout>
        </LinearLayout>
    </ScrollView>

    <!-- نوار ناوبری پایین ۳ تبه -->
    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="56dp"
        android:background="#0F141E"
        android:orientation="horizontal"
        android:padding="6dp">

        <Button
            android:id="@+id/nav_overlay"
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_marginEnd="4dp"
            android:layout_weight="1"
            android:backgroundTint="#38BDF8"
            android:text="پنجره شناور"
            android:textColor="#090B10"
            android:textSize="12sp"
            android:textStyle="bold" />

        <Button
            android:id="@+id/nav_capture"
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_marginEnd="4dp"
            android:layout_weight="1"
            android:backgroundTint="#1E293B"
            android:text="ضبط زنده"
            android:textColor="#CBD5E1"
            android:textSize="12sp"
            android:textStyle="bold" />

        <Button
            android:id="@+id/nav_archive"
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_weight="1"
            android:backgroundTint="#1E293B"
            android:text="آرشیو"
            android:textColor="#CBD5E1"
            android:textSize="12sp"
            android:textStyle="bold" />
    </LinearLayout>
</LinearLayout>
`,
  },
  {
    path: 'app/src/main/res/drawable/glass_overlay_bg.xml',
    label: 'glass_overlay_bg.xml',
    language: 'xml',
    description: 'پس‌زمینه تیره نیمه‌شفاف و حاشیه ظریف برای پنجره شناور روی ویدیو',
    content: `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#CC090B10" />
    <corners android:radius="20dp" />
    <stroke
        android:width="1dp"
        android:color="#33FFFFFF" />
</shape>
`,
  },
  {
    path: 'app/src/main/res/drawable/overlay_icon_btn_bg.xml',
    label: 'overlay_icon_btn_bg.xml',
    language: 'xml',
    description: 'پس‌زمینه ساده و گرد برای دکمه‌های آیکونی پنجره شناور',
    content: `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"
    android:shape="rectangle">
    <solid android:color="#1AFFFFFF" />
    <corners android:radius="10dp" />
</shape>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_minimize.xml',
    label: 'ic_simple_minimize.xml',
    language: 'xml',
    description: 'آیکون ساده جمع کردن پنجره به حباب',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M5,12H19"
        android:strokeWidth="2.2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_close.xml',
    label: 'ic_simple_close.xml',
    language: 'xml',
    description: 'آیکون ساده بستن پنجره شناور',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M6,6L18,18M18,6L6,18"
        android:strokeWidth="2.2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_resize.xml',
    label: 'ic_simple_resize.xml',
    language: 'xml',
    description: 'آیکون ساده تغییر اندازه گوشه پنجره',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M14,20L20,14M8,20L20,8"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_pause.xml',
    label: 'ic_simple_pause.xml',
    language: 'xml',
    description: 'آیکون ساده توقف موقت ترجمه',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M9,6V18M15,6V18"
        android:strokeWidth="2.4"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_play.xml',
    label: 'ic_simple_play.xml',
    language: 'xml',
    description: 'آیکون ساده ادامه ترجمه',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M8,5.5V18.5L18.5,12Z" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_volume.xml',
    label: 'ic_simple_volume.xml',
    language: 'xml',
    description: 'آیکون ساده بلندگو برای روخوانی اسپانیایی',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M11,5L6,9H3V15H6L11,19V5Z"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M15.5,8.5C16.8,9.8 16.8,14.2 15.5,15.5M18.5,6C21,8.8 21,15.2 18.5,18"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_copy.xml',
    label: 'ic_simple_copy.xml',
    language: 'xml',
    description: 'آیکون ساده کپی متن',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M9,9H19V19H9Z"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M5,15V5H15"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_bookmark.xml',
    label: 'ic_simple_bookmark.xml',
    language: 'xml',
    description: 'آیکون ساده ذخیره در آرشیو',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M6,4H18V20L12,15.5L6,20Z"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`,
  },
  {
    path: 'app/src/main/res/drawable/ic_simple_clear.xml',
    label: 'ic_simple_clear.xml',
    language: 'xml',
    description: 'آیکون ساده پاک کردن متن‌های پنجره شناور',
    content: `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M4,7H20M9,7V4H15V7M7,7L8,20H16L17,7"
        android:strokeWidth="2"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`,
  },
  {
    path: 'app/build.gradle.kts',
    label: 'app/build.gradle.kts',
    language: 'kotlin',
    description: 'تنظیمات Gradle ماژول app برای بیلد APK روی اندروید ۸ تا ۱۵',
    content: `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.floatinglingua.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.floatinglingua.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        val rawKey = System.getenv("GEMINI_API_KEY") ?: ""
        val apiKey = rawKey
            .substringAfter("GEMINI_API_KEY=", rawKey)
            .replace("\\\"", "")
            .replace("'", "")
            .replace("\\u0060", "")
            .replace(Regex("\\\\s+"), "")
            .takeIf { it.isNotBlank() }
            ?: "YOUR_GEMINI_API_KEY"
        val rawBackendUrl = System.getenv("BACKEND_URL") ?: ""
        val backendUrl = rawBackendUrl
            .substringAfter("BACKEND_URL=", rawBackendUrl)
            .replace("\\\"", "")
            .replace("'", "")
            .replace("\\u0060", "")
            .replace(Regex("\\\\s+"), "")
            .trimEnd('/')
        buildConfigField("String", "GEMINI_API_KEY", "\\"\$apiKey\\"")
        buildConfigField("String", "BACKEND_URL", "\\"\$backendUrl\\"")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
`,
  },
  {
    path: 'build.gradle.kts',
    label: 'build.gradle.kts (Root)',
    language: 'kotlin',
    description: 'فایل Gradle ریشه پروژه اندروید',
    content: `plugins {
    id("com.android.application") version "8.7.3" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
`,
  },
  {
    path: 'settings.gradle.kts',
    label: 'settings.gradle.kts',
    language: 'kotlin',
    description: 'تعریف مخازن و ماژول پروژه برای همگام‌سازی Gradle و ساخت APK',
    content: `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "live-idioma"
include(":app")
`,
  },
  {
    path: 'gradle.properties',
    label: 'gradle.properties',
    language: 'markdown',
    description: 'پیکربندی AndroidX و حافظه Gradle برای بیلد سریع APK',
    content: `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
kotlin.code.style=official
android.nonTransitiveRClass=true
`,
  },
  {
    path: '.github/workflows/build-apk.yml',
    label: 'GitHub Actions APK Builder',
    language: 'markdown',
    description: 'ساخت خودکار فایل نصبی app-debug.apk در GitHub بدون نیاز به نصب Android Studio',
    content: `name: Build Android APK

on:
  workflow_dispatch:
  push:
    branches: [ main, master ]

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'
      - uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.10.2'
          validate-wrappers: false
      - name: Setup Android SDK 35
        run: |
          SDK_DIR="\${ANDROID_HOME:-\${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
          SDKMANAGER=\$(find "\$SDK_DIR" -name sdkmanager -type f 2>/dev/null | head -n 1)
          if [ -n "\$SDKMANAGER" ]; then
            yes | "\$SDKMANAGER" --licenses > /dev/null 2>&1 || true
            "\$SDKMANAGER" "platforms;android-35" "build-tools;35.0.0" > /dev/null 2>&1 || true
          fi
      - name: Assemble Debug APK
        env:
          GEMINI_API_KEY: \${{ secrets.GEMINI_API_KEY }}
          BACKEND_URL: \${{ secrets.BACKEND_URL }}
        run: |
          PROJECT_DIR=\$(find . -maxdepth 3 -name "settings.gradle.kts" -printf '%h\\n' 2>/dev/null | head -n 1)
          if [ -n "\$PROJECT_DIR" ]; then
            cd "\$PROJECT_DIR"
          fi
          gradle assembleDebug --no-daemon --stacktrace
      - name: Upload APK
        uses: actions/upload-artifact@v4
        with:
          name: live-idioma-debug-apk
          path: '**/outputs/apk/debug/app-debug.apk'
`,
  },
];
