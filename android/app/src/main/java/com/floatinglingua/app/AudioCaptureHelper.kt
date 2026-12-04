package com.floatinglingua.app

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Process
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.sqrt

data class CapturedAudioChunk(
    val wavBytes: ByteArray,
    val rms: Double,
    val peak: Int,
    val isDigitalSilence: Boolean,
    val durationMs: Long
)

class AudioCaptureHelper(
    private val context: Context,
    private val mediaProjection: MediaProjection? = null
) {
    private val targetSampleRate = 16000
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    fun isHeadphoneConnected(): Boolean {
        val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        return outputs.any { dev ->
            when (dev.type) {
                AudioDeviceInfo.TYPE_WIRED_HEADSET,
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                AudioDeviceInfo.TYPE_USB_HEADSET,
                AudioDeviceInfo.TYPE_USB_DEVICE -> true
                else -> Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                    (dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        dev.type == AudioDeviceInfo.TYPE_BLE_SPEAKER ||
                        dev.type == AudioDeviceInfo.TYPE_BLE_BROADCAST)
            }
        }
    }

    fun isMediaAudioPlaying(): Boolean {
        return try {
            audioManager.isMusicActive
        } catch (_: Exception) {
            false
        }
    }

    @SuppressLint("MissingPermission")
    fun streamPlaybackCaptureChunks(
        chunkDurationMs: Long = 2400L,
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onChunk: (CapturedAudioChunk) -> Unit
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val projection = mediaProjection ?: return

        val config = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .excludeUid(Process.myUid())
            .build()

        // برخی هدفون‌های بلوتوث/USB فقط در 48kHz یا 44.1kHz خروجی PlaybackCapture می‌دهند
        var recorder: AudioRecord? = null
        var captureRate = targetSampleRate
        var minBuf = 4096

        for (candidateRate in listOf(16000, 48000, 44100)) {
            val rawMinBuf = AudioRecord.getMinBufferSize(
                candidateRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            val safeMin = if (rawMinBuf > 0) rawMinBuf else 4096
            val fmt = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(candidateRate)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build()
            val candidate = try {
                AudioRecord.Builder()
                    .setAudioFormat(fmt)
                    .setBufferSizeInBytes(safeMin * 4)
                    .setAudioPlaybackCaptureConfig(config)
                    .build()
            } catch (_: Exception) {
                null
            }
            if (candidate != null && candidate.state == AudioRecord.STATE_INITIALIZED) {
                recorder = candidate
                captureRate = candidateRate
                minBuf = safeMin
                break
            } else {
                candidate?.release()
            }
        }

        val activeRecorder = recorder ?: return
        val buffer = ByteArray(minBuf)
        val pcmStream = ByteArrayOutputStream()
        var chunkStartMs = System.currentTimeMillis()

        try {
            activeRecorder.startRecording()
            while (shouldContinue()) {
                val read = activeRecorder.read(buffer, 0, buffer.size)
                if (isPaused()) {
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    continue
                }
                if (read > 0) {
                    pcmStream.write(buffer, 0, read)
                }
                val elapsed = System.currentTimeMillis() - chunkStartMs
                if (elapsed >= chunkDurationMs) {
                    val rawPcm = pcmStream.toByteArray()
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    if (rawPcm.isNotEmpty()) {
                        onChunk(buildAnalyzedChunk(rawPcm, captureRate, elapsed))
                    }
                }
            }
            if (activeRecorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                activeRecorder.stop()
            }
        } catch (_: Exception) {
            // خروج تمیز از حلقه ضبط
        } finally {
            activeRecorder.release()
        }
    }

    @SuppressLint("MissingPermission")
    fun streamMicCaptureChunks(
        chunkDurationMs: Long = 2400L,
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onChunk: (CapturedAudioChunk) -> Unit
    ) {
        val rawMinBuf = AudioRecord.getMinBufferSize(
            targetSampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val minBuf = if (rawMinBuf > 0) rawMinBuf else 4096

        val recorder = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 4
            )
        } catch (_: Exception) {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 4
            )
        }

        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            return
        }

        val buffer = ByteArray(minBuf)
        val pcmStream = ByteArrayOutputStream()
        var chunkStartMs = System.currentTimeMillis()

        try {
            recorder.startRecording()
            while (shouldContinue()) {
                val read = recorder.read(buffer, 0, buffer.size)
                if (isPaused()) {
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    continue
                }
                if (read > 0) {
                    pcmStream.write(buffer, 0, read)
                }
                val elapsed = System.currentTimeMillis() - chunkStartMs
                if (elapsed >= chunkDurationMs) {
                    val rawPcm = pcmStream.toByteArray()
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    if (rawPcm.isNotEmpty()) {
                        onChunk(buildAnalyzedChunk(rawPcm, targetSampleRate, elapsed))
                    }
                }
            }
            if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                recorder.stop()
            }
        } catch (_: Exception) {
            // خروج تمیز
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
            targetSampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val minBuf = if (rawMinBuf > 0) rawMinBuf else 4096

        val recorder = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 2
            )
        } catch (_: Exception) {
            null
        } ?: return null

        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            return null
        }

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
            if (pcmBytes.isEmpty()) null else wrapPcmAsWav(pcmBytes, targetSampleRate, 1, 16)
        } catch (_: Exception) {
            null
        } finally {
            recorder.release()
        }
    }

    private fun buildAnalyzedChunk(rawPcm: ByteArray, captureRate: Int, durationMs: Long): CapturedAudioChunk {
        val (outPcm, outRate) = when (captureRate) {
            48000 -> downsamplePcm16(rawPcm, 3) to 16000
            44100 -> downsamplePcm16(rawPcm, 2) to 22050
            else -> rawPcm to captureRate
        }
        val sampleCount = outPcm.size / 2
        var sumSq = 0.0
        var peak = 0
        for (i in 0 until sampleCount) {
            val low = outPcm[i * 2].toInt() and 0xFF
            val high = outPcm[i * 2 + 1].toInt()
            val sample = (high shl 8) or low
            val mag = abs(sample)
            if (mag > peak) peak = mag
            sumSq += sample.toDouble() * sample.toDouble()
        }
        val rms = if (sampleCount > 0) sqrt(sumSq / sampleCount) else 0.0
        return CapturedAudioChunk(
            wavBytes = wrapPcmAsWav(outPcm, outRate, 1, 16),
            rms = rms,
            peak = peak,
            isDigitalSilence = peak == 0,
            durationMs = durationMs
        )
    }

    private fun downsamplePcm16(pcm: ByteArray, factor: Int): ByteArray {
        if (factor <= 1) return pcm
        val totalSamples = pcm.size / 2
        val out = ByteArrayOutputStream((pcm.size / factor) + 2)
        var i = 0
        while (i < totalSamples) {
            out.write(pcm[i * 2].toInt())
            out.write(pcm[i * 2 + 1].toInt())
            i += factor
        }
        return out.toByteArray()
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
