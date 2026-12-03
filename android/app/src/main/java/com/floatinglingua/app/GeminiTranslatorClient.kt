package com.floatinglingua.app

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

                val spanishText = spanishList.joinToString("\n").ifBlank { root.optString("spanish", "") }
                val persianText = persianList.joinToString("\n").ifBlank { root.optString("persian", "") }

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
