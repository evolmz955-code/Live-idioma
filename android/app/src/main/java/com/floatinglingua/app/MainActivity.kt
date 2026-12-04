package com.floatinglingua.app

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
            tvWidthValue.text = "${selectedWidthDp}dp"
            seekWidth.progress = (selectedWidthDp - 248).coerceIn(0, 162)
        }
        seekWidth.max = 162
        refreshSizeHighlights(prefs.getInt("windowWidthDp", 320).coerceIn(248, 410))
        seekWidth.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                val widthDp = (progress + 248).coerceIn(248, 410)
                tvWidthValue.text = "${widthDp}dp"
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
        tvOpacityValue.text = "${currentOpacity}%"
        seekOpacity.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(seekBar: SeekBar?, progress: Int, fromUser: Boolean) {
                val opacity = (progress + 25).coerceIn(25, 98)
                tvOpacityValue.text = "${opacity}%"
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
            val cleanUrl = etBackendUrl.text.toString().trim().trim('"', '\'').trimEnd('/')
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
            val cleanUrl = etBackendUrl.text.toString().trim().trim('"', '\'').trimEnd('/')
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
                title = "ضبط زنده ${System.currentTimeMillis() / 1000}",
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
                    tvCaptureLang.text = "زبان شناسایی‌شده: $capturedLang"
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

        tvArchiveCount.text = "${filtered.size} مورد"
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
                text = "${item.title} • ${item.detectedLanguage}"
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
        val wordRegex = Regex("[\\p{L}\\p{N}\\p{M}]+(?:['’\\-\\u200C][\\p{L}\\p{N}\\p{M}]+)*")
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
            text = "در حال دریافت معنی و توضیح «$word»..."
            setTextColor(Color.parseColor("#E2E8F0"))
            textSize = 14f
            val pad = (18 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad / 2, pad, pad / 2)
        }

        val dialog = AlertDialog.Builder(this)
            .setTitle("معنی کلمه: $word")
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
                        append("نقش: ").append(info.partOfSpeech).append("\n\n")
                        append("معنی: ").append(info.meaningPersian)
                        if (info.spanishEquivalent.isNotBlank() && !isSpanish) {
                            append("\n\nمعادل اسپانیایی: ").append(info.spanishEquivalent)
                        }
                        if (info.contextNote.isNotBlank()) {
                            append("\n\nکاربرد در جمله:\n").append(info.contextNote)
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
        val combined = "ES:\n$spanish\n\nFA:\n$persian"
        clipboard.setPrimaryClip(ClipData.newPlainText("live idioma", combined))
        Toast.makeText(this, "متن اسپانیایی و فارسی کپی شد", Toast.LENGTH_SHORT).show()
    }

    private fun ensureOverlayAndStart() {
        if (!Settings.canDrawOverlays(this)) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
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
