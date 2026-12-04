package com.floatinglingua.app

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
import java.util.concurrent.ConcurrentHashMap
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
    private var mediaProjection: MediaProjection? = null
    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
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

    private fun startLiveAudioTranslationLoop() {
        val projection = mediaProjection
        if (activeAudioSourceMode != "mic" && projection == null) return

        val captureHelper = AudioCaptureHelper(this, projection)
        val seqCounter = AtomicLong(0L)
        val droppedSeqs = ConcurrentHashMap.newKeySet<Long>()
        val audioChannel = Channel<Pair<Long, CapturedAudioChunk>>(
            capacity = 6,
            onBufferOverflow = BufferOverflow.DROP_OLDEST,
            onUndeliveredElement = { (droppedSeq, _) ->
                droppedSeqs.add(droppedSeq)
            }
        )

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

        // Producer: ضبط پیوسته و سریع با قطعات ۱۱۵۰ میلی‌ثانیه‌ای و هم‌پوشانی ۲۵۰ میلی‌ثانیه‌ای
        producerJob = serviceScope.launch(Dispatchers.IO) {
            var digitalSilenceCount = 0
            val onChunk: (CapturedAudioChunk) -> Unit = { chunk ->
                if (!isTranslationPaused) {
                    val hasSpeechEnergy = chunk.isLikelySpeech && (chunk.rms >= 42.0 || chunk.peak >= 220)
                    if (chunk.isDigitalSilence && captureHelper.isMediaAudioPlaying()) {
                        digitalSilenceCount++
                        if (digitalSilenceCount >= 3) {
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
                    chunkDurationMs = 1150L,
                    overlapMs = 250L,
                    shouldContinue = { isActive && activeAudioSourceMode == "mic" },
                    isPaused = { isTranslationPaused },
                    onChunk = onChunk
                )
            } else {
                captureHelper.streamPlaybackCaptureChunks(
                    chunkDurationMs = 1150L,
                    overlapMs = 250L,
                    shouldContinue = { isActive && activeAudioSourceMode != "mic" },
                    isPaused = { isTranslationPaused },
                    onChunk = onChunk
                )
            }
            audioChannel.close()
        }

        // Consumer: ۲ ورکر موازی با حفظ ترتیب زمانی تا هیچ جمله‌ای حذف نشود و هم‌زمان با ویدیو پیش برود
        consumerJob = serviceScope.launch(Dispatchers.IO) {
            lastContextLine = ""
            val stateMutex = Mutex()
            val uiMutex = Mutex()
            val completedOutcomes = mutableMapOf<Long, Pair<Long, TranslationOutcome>>()
            var nextEmitSeq = 1L
            var lastEmittedNormEs = ""
            var lastHandledEpoch = clearEpoch

            coroutineScope {
                repeat(2) {
                    launch {
                        for ((seq, chunk) in audioChannel) {
                            if (!isActive) break
                            val epochAtStart = clearEpoch
                            val outcome = if (isTranslationPaused) {
                                TranslationOutcome.NoSpeech
                            } else {
                                val contextSnapshot = stateMutex.withLock { lastContextLine }
                                geminiClient.transcribeAndTranslate(
                                    chunk.wavBytes,
                                    "audio/wav",
                                    contextSnapshot,
                                    preferLiveEndpoint = true
                                )
                            }

                            stateMutex.withLock {
                                completedOutcomes[seq] = epochAtStart to outcome
                            }

                            var hadError = false
                            uiMutex.withLock {
                                val readyToEmit = mutableListOf<Pair<Long, TranslationOutcome>>()
                                stateMutex.withLock {
                                    while (true) {
                                        if (droppedSeqs.remove(nextEmitSeq)) {
                                            nextEmitSeq++
                                            continue
                                        }
                                        val nextPair = completedOutcomes.remove(nextEmitSeq) ?: break
                                        readyToEmit.add(nextPair)
                                        nextEmitSeq++
                                    }
                                }

                                for ((itemEpoch, item) in readyToEmit) {
                                    if (itemEpoch != clearEpoch) continue
                                    when (item) {
                                        is TranslationOutcome.Success -> {
                                            val result = item.caption
                                            val newEs = result.spanish.trim()
                                            val newFa = result.persian.trim()
                                            if (newEs.isNotBlank() && newFa.isNotBlank() && !isTranslationPaused && itemEpoch == clearEpoch) {
                                                val normNew = newEs.lowercase().replace(Regex("[^\\p{L}\\p{N}\\s]"), "").replace(Regex("\\s+"), " ").trim()
                                                val isDuplicate = stateMutex.withLock {
                                                    if (itemEpoch != lastHandledEpoch) {
                                                        lastHandledEpoch = itemEpoch
                                                        lastEmittedNormEs = ""
                                                    }
                                                    val dup = normNew.isEmpty() || normNew == lastEmittedNormEs
                                                    if (!dup) {
                                                        lastEmittedNormEs = normNew
                                                        val anchor = result.heardText.ifBlank { newEs }
                                                        lastContextLine = anchor.lines().lastOrNull()?.take(60) ?: anchor.take(60)
                                                    }
                                                    dup
                                                }
                                                if (!isDuplicate) {
                                                    withContext(Dispatchers.Main) {
                                                        spanishHistory.add(newEs)
                                                        persianHistory.add(newFa)
                                                        if (spanishHistory.size > 40) spanishHistory.removeAt(0)
                                                        if (persianHistory.size > 40) persianHistory.removeAt(0)

                                                        latestSpanish = spanishHistory.joinToString("\n")
                                                        latestPersian = persianHistory.joinToString("\n")

                                                        val visibleEs = spanishHistory.takeLast(10).joinToString("\n")
                                                        val visibleFa = persianHistory.takeLast(10).joinToString("\n")
                                                        val headphoneSuffix = if (captureHelper.isHeadphoneConnected() && activeAudioSourceMode != "mic") " • هدفون" else ""
                                                        lastDetectedLanguage = result.detectedLanguage + headphoneSuffix
                                                        tvDetectedLang.text = lastDetectedLanguage
                                                        tvSpanish.text = visibleEs
                                                        tvPersian.text = visibleFa
                                                        captionScroll.post {
                                                            captionScroll.fullScroll(View.FOCUS_DOWN)
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        is TranslationOutcome.NoSpeech -> {
                                            // سکوت یا موسیقی بدون گفتار: زیرنویس قبلی دست‌نخورده می‌ماند و توهم تولید نمی‌شود
                                        }
                                        is TranslationOutcome.Error -> {
                                            hadError = true
                                            withContext(Dispatchers.Main) {
                                                tvDetectedLang.text = item.message
                                            }
                                        }
                                    }
                                }
                            }
                            if (hadError) {
                                delay(250L)
                            }
                        }
                    }
                }
            }
        }
    }

    private fun copyCurrentTranscript() {
        if (latestSpanish.isBlank() && latestPersian.isBlank()) return
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val combined = "ES:\n$latestSpanish\n\nFA:\n$latestPersian"
        clipboard.setPrimaryClip(ClipData.newPlainText("live idioma", combined))
        Toast.makeText(this, "متن اسپانیایی و فارسی کپی شد", Toast.LENGTH_SHORT).show()
    }

    private fun saveCurrentTranscript() {
        if (latestSpanish.isBlank() && latestPersian.isBlank()) return
        repository.saveTranscript(
            title = "زیرنویس زنده ${System.currentTimeMillis() / 1000}",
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
