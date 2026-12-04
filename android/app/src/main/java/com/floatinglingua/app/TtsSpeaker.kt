package com.floatinglingua.app

import android.content.Context
import android.media.AudioAttributes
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
