package com.floatinglingua.app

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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
    private var captureJob: Job? = null
    private var mediaProjection: MediaProjection? = null
    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            captureJob?.cancel()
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

    private var latestSpanish = ""
    private var latestPersian = ""
    private var lastDetectedLanguage = "در حال گوش دادن..."
    private var isCollapsedToBubble = false
    @Volatile
    private var isTranslationPaused = false

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val prefs = getSharedPreferences("live_idioma_prefs", MODE_PRIVATE)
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
            applyWindowAppearance(savedColor, savedOpacity)
            applyWindowSize(widthDp, captionHeightDp)
            ttsSpeaker.setRate(savedRate)
            if (::overlayView.isInitialized && overlayView.isAttachedToWindow) {
                windowManager.updateViewLayout(overlayView, layoutParams)
            }
            return START_STICKY
        }

        val notification = buildForegroundNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }

        if (resultCode == Activity.RESULT_OK && resultData != null) {
            val projectionManager =
                getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = projectionManager.getMediaProjection(resultCode, resultData)
            projection?.registerCallback(projectionCallback, Handler(Looper.getMainLooper()))
            mediaProjection = projection
            startLiveAudioTranslationLoop()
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
            gravity = Gravity.TOP or Gravity.START
            x = 36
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

    private fun toggleTranslationPause() {
        isTranslationPaused = !isTranslationPaused
        val btnPause = overlayView.findViewById<ImageButton>(R.id.btn_pause_translate)
        if (isTranslationPaused) {
            btnPause.setImageResource(android.R.drawable.ic_media_play)
            tvDetectedLang.text = "ترجمه متوقف شد (Pause)"
        } else {
            btnPause.setImageResource(android.R.drawable.ic_media_pause)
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
        var initialW = 0
        var initialH = 0
        var initialTouchX = 0f
        var initialTouchY = 0f

        resizeHandle.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialW = panelView.width.coerceAtLeast(680)
                    initialH = panelView.height.coerceAtLeast(520)
                    initialTouchX = event.rawX
                    initialTouchY = event.rawY
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val newW = (initialW + (event.rawX - initialTouchX).toInt()).coerceIn(620, 1020)
                    val newH = (initialH + (event.rawY - initialTouchY).toInt()).coerceIn(480, 1280)
                    layoutParams.width = newW
                    layoutParams.height = newH
                    windowManager.updateViewLayout(overlayView, layoutParams)
                    true
                }
                else -> false
            }
        }
    }

    private fun applyWindowAppearance(colorHex: String, opacityPercent: Int) {
        val alpha = ((opacityPercent.coerceIn(25, 98) / 100f) * 255).toInt()
        val parsed = android.graphics.Color.parseColor(colorHex)
        val tinted = android.graphics.Color.argb(
            alpha,
            android.graphics.Color.red(parsed),
            android.graphics.Color.green(parsed),
            android.graphics.Color.blue(parsed)
        )
        val drawable = android.graphics.drawable.GradientDrawable().apply {
            setColor(tinted)
            cornerRadius = 48f
            setStroke(2, 0x33FFFFFF)
        }
        panelView.background = drawable
    }

    private fun applyWindowSize(widthDp: Int, captionHeightDp: Int) {
        val density = resources.displayMetrics.density
        val panelLp = panelView.layoutParams
        panelLp.width = (widthDp.coerceIn(240, 420) * density).toInt()
        panelView.layoutParams = panelLp

        val scrollLp = captionScroll.layoutParams
        scrollLp.height = (captionHeightDp.coerceIn(100, 300) * density).toInt()
        captionScroll.layoutParams = scrollLp
    }

    private fun toggleCollapse(collapse: Boolean) {
        isCollapsedToBubble = collapse
        bubbleView.visibility = if (collapse) View.VISIBLE else View.GONE
        panelView.visibility = if (collapse) View.GONE else View.VISIBLE
        windowManager.updateViewLayout(overlayView, layoutParams)
    }

    private fun startLiveAudioTranslationLoop() {
        val projection = mediaProjection ?: return
        val captureHelper = AudioCaptureHelper(this, projection)

        captureJob?.cancel()
        captureJob = serviceScope.launch(Dispatchers.IO) {
            while (isActive) {
                if (isTranslationPaused) {
                    kotlinx.coroutines.delay(250L)
                    continue
                }
                val wavBytes = captureHelper.recordChunkWav(durationMs = 4500L)
                if (wavBytes != null && !isTranslationPaused) {
                    when (val outcome = geminiClient.transcribeAndTranslate(wavBytes)) {
                        is TranslationOutcome.Success -> {
                            val result = outcome.caption
                            if (result.spanish.isNotBlank() && !isTranslationPaused) {
                                withContext(Dispatchers.Main) {
                                    latestSpanish = (latestSpanish + "\n" + result.spanish).trim()
                                    latestPersian = (latestPersian + "\n" + result.persian).trim()
                                    lastDetectedLanguage = result.detectedLanguage
                                    tvDetectedLang.text = result.detectedLanguage
                                    tvSpanish.text = latestSpanish
                                    tvPersian.text = latestPersian
                                    captionScroll.post {
                                        captionScroll.fullScroll(View.FOCUS_DOWN)
                                    }
                                }
                            }
                        }
                        is TranslationOutcome.Error -> {
                            withContext(Dispatchers.Main) {
                                tvDetectedLang.text = outcome.message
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
        captureJob?.cancel()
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
