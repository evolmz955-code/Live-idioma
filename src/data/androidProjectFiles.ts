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
                                    latestSpanish = (latestSpanish + "\\n" + result.spanish).trim()
                                    latestPersian = (latestPersian + "\\n" + result.persian).trim()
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
            android:foregroundServiceType="mediaProjection" />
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
import android.text.TextWatcher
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
            } else {
                requestScreenAudioProjection()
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
            Triple(R.id.btn_size_small, 270, 120),
            Triple(R.id.btn_size_medium, 320, 155),
            Triple(R.id.btn_size_large, 365, 210)
        )
        fun refreshSizeHighlights(selectedWidthDp: Int) {
            sizePresets.forEach { (viewId, wDp, _) ->
                val btn = findViewById<Button>(viewId)
                val active = wDp == selectedWidthDp
                btn.setBackgroundColor(Color.parseColor(if (active) "#38BDF8" else "#1E293B"))
                btn.setTextColor(Color.parseColor(if (active) "#090B10" else "#F8FAFC"))
            }
        }
        refreshSizeHighlights(prefs.getInt("windowWidthDp", 320))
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
                text = item.spanish
                setTextColor(Color.parseColor("#F8FAFC"))
                textSize = 14f
                textDirection = View.TEXT_DIRECTION_LTR
                setTextIsSelectable(true)
                setPadding(0, (6 * density).toInt(), 0, (6 * density).toInt())
            }
            val faTv = TextView(this).apply {
                text = item.persian
                setTextColor(Color.parseColor("#BAE6FD"))
                textSize = 14f
                textDirection = View.TEXT_DIRECTION_RTL
                setTextIsSelectable(true)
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
                setOnClickListener { ttsSpeaker.speakSpanish(item.spanish) }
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
                    repository.deleteTranscript(item.id)
                    renderArchiveList()
                    Toast.makeText(this@MainActivity, "از آرشیو حذف شد", Toast.LENGTH_SHORT).show()
                }
            }

            val btnParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = (6 * density).toInt()
            }
            btnRow.addView(speakBtn, btnParams)
            btnRow.addView(copyBtn, btnParams)
            btnRow.addView(delBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

            card.addView(headerTv)
            card.addView(esTv)
            card.addView(faTv)
            card.addView(btnRow)
            archiveListContainer.addView(card)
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
      'ضبط صدای داخلی اپلیکیشن‌ها (MediaProjection) و ضبط زنده میکروفون با خروجی WAV',
    content: `package com.floatinglingua.app

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.os.Build
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

class AudioCaptureHelper(
    private val context: Context,
    private val mediaProjection: MediaProjection? = null
) {
    private val sampleRate = 16000

    @SuppressLint("MissingPermission")
    fun recordChunkWav(durationMs: Long = 4500L): ByteArray? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val projection = mediaProjection ?: return null

        val config = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .build()

        val audioFormat = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(sampleRate)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
            .build()

        val rawMinBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val minBuf = if (rawMinBuf > 0) rawMinBuf else 4096

        val recorder = AudioRecord.Builder()
            .setAudioFormat(audioFormat)
            .setBufferSizeInBytes(minBuf * 2)
            .setAudioPlaybackCaptureConfig(config)
            .build()

        val pcmStream = ByteArrayOutputStream()
        val buffer = ByteArray(minBuf)
        val deadline = System.currentTimeMillis() + durationMs

        return try {
            recorder.startRecording()
            while (System.currentTimeMillis() < deadline) {
                val read = recorder.read(buffer, 0, buffer.size)
                if (read > 0) pcmStream.write(buffer, 0, read)
            }
            if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                recorder.stop()
            }
            val pcmBytes = pcmStream.toByteArray()
            if (pcmBytes.isEmpty()) null else wrapPcmAsWav(pcmBytes, sampleRate, 1, 16)
        } catch (_: Exception) {
            null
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
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val minBuf = if (rawMinBuf > 0) rawMinBuf else 4096

        val recorder = AudioRecord(
            MediaRecorder.AudioSource.MIC,
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuf * 2
        )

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
            if (pcmBytes.isEmpty()) null else wrapPcmAsWav(pcmBytes, sampleRate, 1, 16)
        } catch (_: Exception) {
            null
        } finally {
            recorder.release()
        }
    }

    private fun wrapPcmAsWav(pcm: ByteArray, sampleRate: Int, channels: Int, bits: Int): ByteArray {
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        val byteRate = sampleRate * channels * bits / 8
        header.put("RIFF".toByteArray())
        header.putInt(36 + pcm.size)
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
        header.putInt(pcm.size)
        return header.array() + pcm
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
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class BilingualCaption(
    val detectedLanguage: String,
    val spanish: String,
    val persian: String
)

sealed class TranslationOutcome {
    data class Success(val caption: BilingualCaption) : TranslationOutcome()
    data class Error(val message: String) : TranslationOutcome()
}

class GeminiTranslatorClient(
    private val apiKey: String,
    private val backendUrlProvider: () -> String = { "" }
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(35, TimeUnit.SECONDS)
        .build()

    // gemini-2.5-flash پشتیبانی پایدار از صوت روی کلیدهای استاندارد Google AI Studio دارد
    private val modelOrder = listOf("gemini-2.5-flash", "gemini-3.1-flash-lite", "gemini-4-hydrogen")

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

    fun transcribeAndTranslate(audioBytes: ByteArray, mimeType: String = "audio/wav"): TranslationOutcome {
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
            when (val proxyResult = transcribeViaBackend(cleanBackendUrl, base64Audio, normalizedMime)) {
                is TranslationOutcome.Success -> return proxyResult
                is TranslationOutcome.Error -> backendError = proxyResult.message
            }
        }

        if (!hasValidKey) {
            return TranslationOutcome.Error(
                backendError
                    ?: "لینک سرور Deploy شده را در تب اول وارد کنید یا یک GEMINI_API_KEY معتبر در GitHub Secrets ثبت کنید"
            )
        }

        val prompt = """
            Listen to this short video or voice audio clip in ANY spoken language.
            Return JSON with keys: detectedLanguage (in Persian), spanish (natural Spanish text), persian (fluent Persian translation).
        """.trimIndent()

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
            })
        }

        var lastError = backendError ?: "خطا در ارتباط با هوش مصنوعی"
        for (model in modelOrder) {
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
                    return TranslationOutcome.Success(
                        BilingualCaption(
                            detectedLanguage = parsed.optString("detectedLanguage", "خودکار"),
                            spanish = parsed.optString("spanish", ""),
                            persian = parsed.optString("persian", "")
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
        mimeType: String
    ): TranslationOutcome {
        val payload = JSONObject().apply {
            put("audioBase64", base64Audio)
            put("mimeType", mimeType)
            put("sourceHint", "Android")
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
                val detected = root.optString("detectedLanguage", "خودکار")
                val segments = root.optJSONArray("segments")
                val spanishList = mutableListOf<String>()
                val persianList = mutableListOf<String>()

                if (segments != null) {
                    for (i in 0 until segments.length()) {
                        val seg = segments.optJSONObject(i) ?: continue
                        val es = seg.optString("spanish", "").trim()
                        val fa = seg.optString("persian", "").trim()
                        if (es.isNotEmpty()) spanishList.add(es)
                        if (fa.isNotEmpty()) persianList.add(fa)
                    }
                }

                val spanishText = spanishList.joinToString("\\n").ifBlank { root.optString("spanish", "") }
                val persianText = persianList.joinToString("\\n").ifBlank { root.optString("persian", "") }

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
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import java.util.Locale

class TtsSpeaker(context: Context) : TextToSpeech.OnInitListener {
    private val tts = TextToSpeech(context.applicationContext, this)
    private var ready = false
    private var speechRate = 0.85f
    private var lockedCastilianVoice: Voice? = null

    override fun onInit(status: Int) {
        ready = (status == TextToSpeech.SUCCESS)
        if (ready) {
            val spainLocale = Locale("es", "ES")
            tts.language = spainLocale
            // قفل کردن یک صدای طبیعی و ثابت اسپانیایی (اسپانیا)
            lockedCastilianVoice = tts.voices
                ?.firstOrNull { it.locale == spainLocale && !it.isNetworkConnectionRequired && !it.name.contains("legacy", ignoreCase = true) }
                ?: tts.voices?.firstOrNull { it.locale == spainLocale }
            lockedCastilianVoice?.let { tts.voice = it }
            tts.setSpeechRate(speechRate)
        }
    }

    fun setRate(rate: Float) {
        speechRate = rate.coerceIn(0.5f, 1.5f)
        if (ready) {
            tts.setSpeechRate(speechRate)
        }
    }

    fun speakSpanish(text: String) {
        if (!ready) return
        lockedCastilianVoice?.let { tts.voice = it }
        tts.language = Locale("es", "ES")
        tts.setSpeechRate(speechRate)
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "es_castilian_single_voice")
    }

    fun shutdown() {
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
                android:text="در حال گوش دادن..."
                android:textColor="#38BDF8"
                android:textSize="12sp"
                android:textStyle="bold" />

            <ImageButton
                android:id="@+id/btn_minimize"
                android:layout_width="34dp"
                android:layout_height="34dp"
                android:background="@android:color/transparent"
                android:src="@android:drawable/arrow_down_float"
                android:tint="#CBD5E1" />

            <ImageButton
                android:id="@+id/btn_close"
                android:layout_width="34dp"
                android:layout_height="34dp"
                android:background="@android:color/transparent"
                android:src="@android:drawable/ic_menu_close_clear_cancel"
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
            android:layout_marginTop="8dp"
            android:gravity="center_vertical"
            android:orientation="horizontal">

            <ImageView
                android:id="@+id/resize_handle"
                android:layout_width="28dp"
                android:layout_height="28dp"
                android:contentDescription="تغییر اندازه پنجره"
                android:padding="4dp"
                android:src="@android:drawable/ic_menu_crop"
                android:tint="#94A3B8" />

            <View
                android:layout_width="0dp"
                android:layout_height="1dp"
                android:layout_weight="1" />

            <ImageButton
                android:id="@+id/btn_pause_translate"
                android:layout_width="40dp"
                android:layout_height="40dp"
                android:background="@android:color/transparent"
                android:contentDescription="توقف یا ادامه ترجمه"
                android:src="@android:drawable/ic_media_pause"
                android:tint="#FBBF24" />

            <ImageButton
                android:id="@+id/btn_speak_es"
                android:layout_width="40dp"
                android:layout_height="40dp"
                android:background="@android:color/transparent"
                android:contentDescription="خواندن اسپانیایی"
                android:src="@android:drawable/ic_lock_silent_mode_off"
                android:tint="#38BDF8" />

            <ImageButton
                android:id="@+id/btn_copy"
                android:layout_width="40dp"
                android:layout_height="40dp"
                android:background="@android:color/transparent"
                android:contentDescription="کپی متن"
                android:src="@android:drawable/ic_menu_edit"
                android:tint="#E2E8F0" />

            <ImageButton
                android:id="@+id/btn_save"
                android:layout_width="40dp"
                android:layout_height="40dp"
                android:background="@android:color/transparent"
                android:contentDescription="ذخیره در برنامه"
                android:src="@android:drawable/ic_menu_save"
                android:tint="#34D399" />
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
                            android:layout_marginEnd="4dp"
                            android:layout_weight="1"
                            android:backgroundTint="#1E1B4B"
                            android:text="نیلی"
                            android:textColor="#F8FAFC"
                            android:textSize="11sp" />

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
