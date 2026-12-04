package com.floatinglingua.app

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import java.util.Locale

class TtsSpeaker(context: Context) : TextToSpeech.OnInitListener {
    private val tts = TextToSpeech(context.applicationContext, this)
    private var ready = false
    private var speechRate = 0.85f
    private var lockedCastilianVoice: Voice? = null
    private var queuedSentences: List<String> = emptyList()
    private var currentIndex = 0
    private var activeSessionId = 0L
    private var activeTag: String? = null
    @Volatile
    private var paused = false
    @Volatile
    private var speaking = false

    override fun onInit(status: Int) {
        ready = (status == TextToSpeech.SUCCESS)
        if (ready) {
            tts.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            val spainLocale = Locale("es", "ES")
            tts.language = spainLocale
            // قفل کردن یک صدای طبیعی و ثابت اسپانیایی (اسپانیا)
            lockedCastilianVoice = tts.voices
                ?.firstOrNull { it.locale == spainLocale && !it.isNetworkConnectionRequired && !it.name.contains("legacy", ignoreCase = true) }
                ?: tts.voices?.firstOrNull { it.locale == spainLocale }
            lockedCastilianVoice?.let { tts.voice = it }
            tts.setSpeechRate(speechRate)
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    val expectedPrefix = "es_castilian_${activeSessionId}_"
                    if (utteranceId == null || !utteranceId.startsWith(expectedPrefix) || paused) return
                    currentIndex++
                    if (currentIndex < queuedSentences.size) {
                        speakCurrentChunk()
                    } else {
                        speaking = false
                        paused = false
                        activeTag = null
                    }
                }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    speaking = false
                }
            })
        }
    }

    fun setRate(rate: Float) {
        speechRate = rate.coerceIn(0.5f, 1.5f)
        if (ready) {
            tts.setSpeechRate(speechRate)
        }
    }

    fun speakSpanish(text: String, tag: String? = null) {
        if (!ready) return
        val chunks = text.split(Regex("(?<=[.!?\\n])\\s+|\\n+"))
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        if (chunks.isEmpty()) return

        activeSessionId++
        queuedSentences = chunks
        currentIndex = 0
        activeTag = tag
        paused = false
        speaking = true
        speakCurrentChunk()
    }

    private fun speakCurrentChunk() {
        val chunk = queuedSentences.getOrNull(currentIndex) ?: return
        lockedCastilianVoice?.let { tts.voice = it }
        tts.language = Locale("es", "ES")
        tts.setSpeechRate(speechRate)
        val uttId = "es_castilian_${activeSessionId}_$currentIndex"
        tts.speak(chunk, TextToSpeech.QUEUE_FLUSH, null, uttId)
    }

    fun isTagActive(tag: String): Boolean = speaking && activeTag == tag

    fun isTagPaused(tag: String): Boolean = speaking && paused && activeTag == tag

    fun togglePause(): Boolean {
        if (!speaking || queuedSentences.isEmpty()) return false
        if (!paused) {
            paused = true
            tts.stop()
        } else {
            paused = false
            currentIndex = currentIndex.coerceIn(0, queuedSentences.lastIndex)
            speakCurrentChunk()
        }
        return paused
    }

    fun stop() {
        activeSessionId++
        speaking = false
        paused = false
        activeTag = null
        tts.stop()
    }

    fun shutdown() {
        activeSessionId++
        tts.stop()
        tts.shutdown()
    }
}
