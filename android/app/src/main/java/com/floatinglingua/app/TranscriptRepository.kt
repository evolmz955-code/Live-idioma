package com.floatinglingua.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

class TranscriptRepository(context: Context) {
    private val prefs = context.getSharedPreferences("floating_lingua_archive", Context.MODE_PRIVATE)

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
        }
        val updated = JSONArray().put(entry)
        for (i in 0 until current.length()) {
            updated.put(current.getJSONObject(i))
        }
        prefs.edit().putString("items", updated.toString()).apply()
    }
}
