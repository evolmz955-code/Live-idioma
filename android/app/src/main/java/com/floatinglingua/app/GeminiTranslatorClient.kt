package com.floatinglingua.app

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
        val baseUrl = backendUrlProvider().trim().trim('"', '\'').trimEnd('/')
        return (baseUrl.startsWith("http://") || baseUrl.startsWith("https://")) && !baseUrl.contains("ais-dev-")
    }

    fun openLiveTranslateSocket(listener: LiveStreamListener): WebSocket? {
        val baseUrl = backendUrlProvider().trim().trim('"', '\'').trimEnd('/')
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
        val baseUrl = rawUrl.trim().trim('"', '\'').trimEnd('/')
        if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
            return false to "آدرس سرور باید با https:// شروع شود"
        }
        if (baseUrl.contains("ais-dev-")) {
            return false to "لینک ais-dev فقط در مرورگر کار می‌کند؛ باید برنامه را Deploy کنید"
        }
        val request = Request.Builder()
            .url("$baseUrl/api/health")
            .get()
            .build()
        return try {
            client.newCall(request).execute().use { response ->
                val raw = response.body?.string() ?: ""
                val contentType = response.header("Content-Type") ?: ""
                if (contentType.contains("text/html", ignoreCase = true) || raw.trimStart().startsWith("<")) {
                    return@use false to "این لینک عمومی نیست یا هنوز Deploy نشده است (کد ${response.code})"
                }
                if (!response.isSuccessful) {
                    return@use false to "پاسخ نامعتبر از سرور (${response.code})"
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
            false to "خطا در اتصال به سرور: ${e.localizedMessage ?: "بررسی اینترنت"}"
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

        val cleanBackendUrl = backendUrlProvider().trim().trim('"', '\'').trimEnd('/')
        val cleanKey = apiKey
            .substringAfter("GEMINI_API_KEY=", apiKey)
            .replace("\"", "")
            .replace("'", "")
            .replace("\u0060", "")
            .replace(Regex("\\s+"), "")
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
            "\nPrevious line shown: \"$previousContext\". Keep translating all new spoken words in this clip; only omit if the entire clip is identical to that previous line."
        } else ""

        val prompt = """
            Listen carefully to this short video audio clip in ANY spoken language.
            STRICT ACCURACY & ANTI-HALLUCINATION RULES:
            1. First write ONLY the exact human speech words you clearly hear in "heardText" (in the original language). NEVER guess or invent greetings/filler.
            2. If there is only silence, background music, sound effects, noise, or unintelligible mumble, return:
            {"hasSpeech": false, "heardText": "", "detectedLanguage": "بدون گفتار", "spanish": "", "persian": ""}
            3. If clear human speech is heard, translate ONLY heardText accurately into concise Spanish (es-ES) and fluent Persian:
            {"hasSpeech": true, "heardText": "<exact words heard>", "detectedLanguage": "<spoken language name in Persian, e.g. انگلیسی, ژاپنی, فرانسوی, عربی, اسپانیایی>", "spanish": "<concise natural Spanish>", "persian": "<concise fluent Persian>"}.$contextNote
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
                "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=$cleanKey"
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
                        val lower = "$errStatus $errMsg".lowercase()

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
                            return TranslationOutcome.Error("کلید Gemini نامعتبر یا محدود شده است (${response.code}): $hint")
                        }

                        if (response.code == 404 || response.code == 400) {
                            lastError = "مدل $model پشتیبانی نشد (${response.code})"
                            return@use
                        }

                        if (response.code == 429) {
                            return TranslationOutcome.Error("سقف درخواست Gemini موقتاً پر شد (429)")
                        }

                        lastError = "خطای سرور ترجمه (${response.code})"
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
                .url("$baseUrl/api/live-caption")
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
                            "لینک سرور عمومی نیست یا هنوز Deploy نشده است (${response.code})"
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
                        return TranslationOutcome.Error(serverErr.ifBlank { "خطای سرور ترجمه (${response.code})" })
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
            .url("$baseUrl/api/transcribe-translate")
            .post(payload.toString().toRequestBody("application/json".toMediaType()))
            .build()

        return try {
            client.newCall(request).execute().use { response ->
                val raw = response.body?.string() ?: ""
                val contentType = response.header("Content-Type") ?: ""
                if (contentType.contains("text/html", ignoreCase = true) || raw.trimStart().startsWith("<")) {
                    return@use TranslationOutcome.Error(
                        "لینک سرور عمومی نیست یا هنوز Deploy نشده است (${response.code})"
                    )
                }
                if (!response.isSuccessful) {
                    val serverErr = try {
                        JSONObject(raw).optString("error", "")
                    } catch (_: Exception) {
                        ""
                    }
                    return@use TranslationOutcome.Error(
                        serverErr.ifBlank { "خطای سرور ترجمه (${response.code})" }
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

                val spanishText = spanishList.joinToString("\n").ifBlank { root.optString("spanish", "").trim() }
                val persianText = persianList.joinToString("\n").ifBlank { root.optString("persian", "").trim() }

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

        val cacheKey = "${if (isSpanish) "es" else "fa"}:${cleanWord.lowercase()}:${sentence.take(80)}"
        wordCache[cacheKey]?.let { return WordLookupOutcome.Success(it) }

        val cleanBackendUrl = backendUrlProvider().trim().trim('"', '\'').trimEnd('/')
        if (cleanBackendUrl.startsWith("http://") || cleanBackendUrl.startsWith("https://")) {
            val payload = JSONObject().apply {
                put("word", cleanWord)
                put("sentence", sentence.take(400))
                put("isSpanish", isSpanish)
            }
            val request = Request.Builder()
                .url("$cleanBackendUrl/api/word-meaning")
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
            .replace("\"", "")
            .replace("'", "")
            .replace("\u0060", "")
            .replace(Regex("\\s+"), "")
        val hasValidKey = cleanKey.isNotBlank() && cleanKey != "YOUR_GEMINI_API_KEY"

        if (hasValidKey) {
            val prompt = """
                Explain the word "$cleanWord" (${if (isSpanish) "Spanish word" else "Persian word in bilingual text"}) for a Persian-speaking user.
                Context sentence: "${sentence.take(300)}"
                Return strict JSON:
                {"word":"$cleanWord","partOfSpeech":"<Persian grammatical role>","meaningPersian":"<clear Persian meaning>","spanishEquivalent":"<Spanish base form or equivalent>","contextNote":"<1 short Persian sentence about its meaning in this context>"}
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
                    .url("https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=$cleanKey")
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
