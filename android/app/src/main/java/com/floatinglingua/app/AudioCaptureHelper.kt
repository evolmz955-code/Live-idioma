package com.floatinglingua.app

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
