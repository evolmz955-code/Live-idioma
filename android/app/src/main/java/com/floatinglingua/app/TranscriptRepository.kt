package com.floatinglingua.app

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
