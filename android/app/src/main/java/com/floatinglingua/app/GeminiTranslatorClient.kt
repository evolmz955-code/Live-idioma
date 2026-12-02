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

class GeminiTranslatorClient(private val apiKey: String) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    fun transcribeAndTranslate(wavBytes: ByteArray): BilingualCaption? {
        val base64Audio = Base64.encodeToString(wavBytes, Base64.NO_WRAP)
        val endpoint =
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?key=$apiKey"

        val prompt = """
            Listen to this short video audio clip in ANY spoken language.
            Return JSON with keys: detectedLanguage (in Persian), spanish (natural Spanish text), persian (fluent Persian translation).
        """.trimIndent()

        val bodyJson = JSONObject().apply {
            put("contents", JSONArray().put(JSONObject().apply {
                put("parts", JSONArray().apply {
                    put(JSONObject().apply {
                        put("inlineData", JSONObject().apply {
                            put("mimeType", "audio/wav")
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

        val request = Request.Builder()
            .url(endpoint)
            .post(bodyJson.toString().toRequestBody("application/json".toMediaType()))
            .build()

        return try {
            client.newCall(request).execute().use { response ->
                val raw = response.body?.string() ?: return null
                val root = JSONObject(raw)
                val text = root.getJSONArray("candidates")
                    .getJSONObject(0)
                    .getJSONObject("content")
                    .getJSONArray("parts")
                    .getJSONObject(0)
                    .getString("text")
                val parsed = JSONObject(text)
                BilingualCaption(
                    detectedLanguage = parsed.optString("detectedLanguage", "خودکار"),
                    spanish = parsed.optString("spanish", ""),
                    persian = parsed.optString("persian", "")
                )
            }
        } catch (_: Exception) {
            null
        }
    }
}
