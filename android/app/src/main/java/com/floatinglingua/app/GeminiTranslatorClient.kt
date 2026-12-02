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

class GeminiTranslatorClient(private val apiKey: String) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    private val modelOrder = listOf("gemini-3.1-flash-lite", "gemini-4-hydrogen", "gemini-2.5-flash")

    fun transcribeAndTranslate(audioBytes: ByteArray, mimeType: String = "audio/wav"): TranslationOutcome {
        if (apiKey.isBlank() || apiKey == "YOUR_GEMINI_API_KEY") {
            return TranslationOutcome.Error("کلید GEMINI_API_KEY در GitHub Secrets ثبت نشده")
        }
        if (audioBytes.size > 14 * 1024 * 1024) {
            return TranslationOutcome.Error("حجم فایل صوتی باید کمتر از ۱۴ مگابایت باشد")
        }

        val normalizedMime = mimeType.substringBefore(';').trim().lowercase().let {
            when (it) {
                "audio/mpeg", "audio/x-mpeg" -> "audio/mp3"
                "audio/x-m4a", "audio/m4a" -> "audio/mp4"
                else -> it.ifBlank { "audio/wav" }
            }
        }

        val base64Audio = Base64.encodeToString(audioBytes, Base64.NO_WRAP)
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

        var lastError = "خطا در ارتباط با هوش مصنوعی"
        for (model in modelOrder) {
            val endpoint =
                "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent?key=$apiKey"
            val request = Request.Builder()
                .url(endpoint)
                .post(bodyJson.toString().toRequestBody("application/json".toMediaType()))
                .build()

            try {
                client.newCall(request).execute().use { response ->
                    val raw = response.body?.string() ?: ""
                    if (!response.isSuccessful) {
                        lastError = when (response.code) {
                            400, 403 -> "کلید Gemini نامعتبر است (${response.code})"
                            404 -> {
                                lastError = "مدل $model یافت نشد"
                                return@use
                            }
                            429 -> "سقف درخواست Gemini موقتاً پر شد (429)"
                            else -> "خطای سرور ترجمه (${response.code})"
                        }
                        return TranslationOutcome.Error(lastError)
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
}
