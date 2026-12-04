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
    val isLikelySpeech: Boolean,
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
    fun streamRawPcm16Frames(
        frameDurationMs: Long = 160L,
        useMic: Boolean,
        shouldContinue: () -> Boolean,
        isPaused: () -> Boolean,
        onFrame: (pcm16k: ByteArray, isActiveSpeech: Boolean, isDigitalSilence: Boolean) -> Unit
    ) {
        var recorder: AudioRecord? = null
        var captureRate = targetSampleRate
        var minBuf = 4096

        if (useMic) {
            val rawMinBuf = AudioRecord.getMinBufferSize(
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            minBuf = if (rawMinBuf > 0) rawMinBuf else 4096
            recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    targetSampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 4
                )
            } catch (_: Exception) {
                null
            }
            if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder?.release()
                recorder = try {
                    AudioRecord(
                        MediaRecorder.AudioSource.MIC,
                        targetSampleRate,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        minBuf * 4
                    )
                } catch (_: Exception) {
                    null
                }
            }
        } else {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
            val projection = mediaProjection ?: return
            val config = AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .excludeUid(Process.myUid())
                .build()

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
        }

        val activeRecorder = recorder ?: return
        if (activeRecorder.state != AudioRecord.STATE_INITIALIZED) {
            activeRecorder.release()
            return
        }

        val readBuf = ByteArray(minBuf.coerceAtMost(4096))
        val targetFrameBytes = (((captureRate * 2L * frameDurationMs) / 1000L).toInt() and -2).coerceAtLeast(640)
        val pcmAccumulator = ByteArrayOutputStream(targetFrameBytes * 2)

        try {
            activeRecorder.startRecording()
            while (shouldContinue()) {
                val read = activeRecorder.read(readBuf, 0, readBuf.size)
                if (isPaused()) {
                    pcmAccumulator.reset()
                    continue
                }
                if (read > 0) {
                    pcmAccumulator.write(readBuf, 0, read)
                }
                if (pcmAccumulator.size() >= targetFrameBytes) {
                    val rawFrame = pcmAccumulator.toByteArray()
                    pcmAccumulator.reset()
                    val pcm16k = resamplePcm16(rawFrame, captureRate, targetSampleRate)
                    val sampleCount = pcm16k.size / 2
                    if (sampleCount > 0) {
                        var sumSq = 0.0
                        var peak = 0
                        for (i in 0 until sampleCount) {
                            val low = pcm16k[i * 2].toInt() and 0xFF
                            val high = pcm16k[i * 2 + 1].toInt()
                            val sample = (high shl 8) or low
                            val mag = abs(sample)
                            if (mag > peak) peak = mag
                            sumSq += sample.toDouble() * sample.toDouble()
                        }
                        val rms = sqrt(sumSq / sampleCount)
                        val isDigitalSilence = peak == 0
                        val isActiveSpeech = rms >= 32.0 || peak >= 180
                        val outPcm = if (isActiveSpeech && peak in 180..9000) {
                            val gain = (14000f / peak.toFloat()).coerceIn(1.0f, 4.5f)
                            applyGainPcm16(pcm16k, gain)
                        } else {
                            pcm16k
                        }
                        onFrame(outPcm, isActiveSpeech, isDigitalSilence)
                    }
                }
            }
            if (activeRecorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                activeRecorder.stop()
            }
        } catch (_: Exception) {
        } finally {
            activeRecorder.release()
        }
    }

    @SuppressLint("MissingPermission")
    fun streamPlaybackCaptureChunks(
        chunkDurationMs: Long = 2600L,
        overlapMs: Long = 350L,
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
        val tailBytesTarget = (((captureRate * 2L * overlapMs) / 1000L).toInt() and -2).coerceAtLeast(0)
        var overlapTail = ByteArray(0)
        var chunkStartMs = System.currentTimeMillis()

        try {
            activeRecorder.startRecording()
            while (shouldContinue()) {
                val read = activeRecorder.read(buffer, 0, buffer.size)
                if (isPaused()) {
                    pcmStream.reset()
                    overlapTail = ByteArray(0)
                    chunkStartMs = System.currentTimeMillis()
                    continue
                }
                if (read > 0) {
                    pcmStream.write(buffer, 0, read)
                }
                val elapsed = System.currentTimeMillis() - chunkStartMs
                if (elapsed >= chunkDurationMs) {
                    val freshPcm = pcmStream.toByteArray()
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    if (freshPcm.isNotEmpty()) {
                        val combined = if (overlapTail.isNotEmpty()) overlapTail + freshPcm else freshPcm
                        overlapTail = if (tailBytesTarget > 0 && freshPcm.size > tailBytesTarget) {
                            freshPcm.copyOfRange(freshPcm.size - tailBytesTarget, freshPcm.size)
                        } else {
                            freshPcm
                        }
                        onChunk(buildAnalyzedChunk(combined, captureRate, elapsed))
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
        chunkDurationMs: Long = 2600L,
        overlapMs: Long = 350L,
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

        var recorder: AudioRecord? = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                targetSampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 4
            )
        } catch (_: Exception) {
            null
        }
        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder?.release()
            recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    targetSampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 4
                )
            } catch (_: Exception) {
                null
            }
        }

        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder?.release()
            return
        }

        val buffer = ByteArray(minBuf)
        val pcmStream = ByteArrayOutputStream()
        val tailBytesTarget = (((targetSampleRate * 2L * overlapMs) / 1000L).toInt() and -2).coerceAtLeast(0)
        var overlapTail = ByteArray(0)
        var chunkStartMs = System.currentTimeMillis()

        try {
            recorder.startRecording()
            while (shouldContinue()) {
                val read = recorder.read(buffer, 0, buffer.size)
                if (isPaused()) {
                    pcmStream.reset()
                    overlapTail = ByteArray(0)
                    chunkStartMs = System.currentTimeMillis()
                    continue
                }
                if (read > 0) {
                    pcmStream.write(buffer, 0, read)
                }
                val elapsed = System.currentTimeMillis() - chunkStartMs
                if (elapsed >= chunkDurationMs) {
                    val freshPcm = pcmStream.toByteArray()
                    pcmStream.reset()
                    chunkStartMs = System.currentTimeMillis()
                    if (freshPcm.isNotEmpty()) {
                        val combined = if (overlapTail.isNotEmpty()) overlapTail + freshPcm else freshPcm
                        overlapTail = if (tailBytesTarget > 0 && freshPcm.size > tailBytesTarget) {
                            freshPcm.copyOfRange(freshPcm.size - tailBytesTarget, freshPcm.size)
                        } else {
                            freshPcm
                        }
                        onChunk(buildAnalyzedChunk(combined, targetSampleRate, elapsed))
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
        val outPcm = resamplePcm16(rawPcm, captureRate, targetSampleRate)
        val outRate = targetSampleRate
        val sampleCount = outPcm.size / 2
        val frameSamples = (outRate / 50).coerceAtLeast(160) // 20ms frame
        var sumSq = 0.0
        var peak = 0
        var frameSumSq = 0.0
        var frameCount = 0
        var activeFrames = 0

        for (i in 0 until sampleCount) {
            val low = outPcm[i * 2].toInt() and 0xFF
            val high = outPcm[i * 2 + 1].toInt()
            val sample = (high shl 8) or low
            val mag = abs(sample)
            if (mag > peak) peak = mag
            val sq = sample.toDouble() * sample.toDouble()
            sumSq += sq
            frameSumSq += sq
            frameCount++
            if (frameCount >= frameSamples) {
                val frameRms = sqrt(frameSumSq / frameCount)
                if (frameRms >= 55.0) {
                    activeFrames++
                }
                frameSumSq = 0.0
                frameCount = 0
            }
        }

        val rms = if (sampleCount > 0) sqrt(sumSq / sampleCount) else 0.0
        val isLikelySpeech = activeFrames >= 2 && (rms >= 42.0 || peak >= 220)
        // تقویت ملایم صدای کم‌حجم ویدیوها برای تشخیص دقیق‌تر بدون اعوجاج
        val finalPcm = if (isLikelySpeech && peak in 160..12000) {
            val gain = (18000f / peak.toFloat()).coerceIn(1.0f, 6.0f)
            applyGainPcm16(outPcm, gain)
        } else {
            outPcm
        }

        return CapturedAudioChunk(
            wavBytes = wrapPcmAsWav(finalPcm, outRate, 1, 16),
            rms = rms,
            peak = peak,
            isDigitalSilence = peak == 0,
            isLikelySpeech = isLikelySpeech,
            durationMs = durationMs
        )
    }

    private fun resamplePcm16(pcm: ByteArray, srcRate: Int, dstRate: Int): ByteArray {
        if (srcRate == dstRate || pcm.size < 4) return pcm
        if (srcRate == 48000 && dstRate == 16000) return downsamplePcm16BoxFilter(pcm, 3)

        val srcSamples = pcm.size / 2
        val dstSamples = ((srcSamples.toLong() * dstRate) / srcRate).toInt().coerceAtLeast(1)
        val out = ByteArray(dstSamples * 2)
        for (i in 0 until dstSamples) {
            val srcPos = (i.toDouble() * srcRate.toDouble()) / dstRate.toDouble()
            val idx0 = srcPos.toInt().coerceIn(0, srcSamples - 1)
            val idx1 = (idx0 + 1).coerceIn(0, srcSamples - 1)
            val frac = srcPos - idx0
            val l0 = pcm[idx0 * 2].toInt() and 0xFF
            val h0 = pcm[idx0 * 2 + 1].toInt()
            val s0 = (h0 shl 8) or l0
            val l1 = pcm[idx1 * 2].toInt() and 0xFF
            val h1 = pcm[idx1 * 2 + 1].toInt()
            val s1 = (h1 shl 8) or l1
            val interp = (s0 + (s1 - s0) * frac).toInt().coerceIn(-32768, 32767)
            out[i * 2] = (interp and 0xFF).toByte()
            out[i * 2 + 1] = ((interp shr 8) and 0xFF).toByte()
        }
        return out
    }

    private fun downsamplePcm16BoxFilter(pcm: ByteArray, factor: Int): ByteArray {
        if (factor <= 1) return pcm
        val totalSamples = pcm.size / 2
        val out = ByteArrayOutputStream((pcm.size / factor) + 4)
        var i = 0
        while (i + factor <= totalSamples) {
            var sum = 0
            for (k in 0 until factor) {
                val idx = (i + k) * 2
                val low = pcm[idx].toInt() and 0xFF
                val high = pcm[idx + 1].toInt()
                sum += (high shl 8) or low
            }
            val avg = (sum / factor).coerceIn(-32768, 32767)
            out.write(avg and 0xFF)
            out.write((avg shr 8) and 0xFF)
            i += factor
        }
        return out.toByteArray()
    }

    private fun applyGainPcm16(pcm: ByteArray, gain: Float): ByteArray {
        val sampleCount = pcm.size / 2
        val out = ByteArray(sampleCount * 2)
        for (i in 0 until sampleCount) {
            val low = pcm[i * 2].toInt() and 0xFF
            val high = pcm[i * 2 + 1].toInt()
            val sample = (high shl 8) or low
            val boosted = (sample * gain).toInt().coerceIn(-32000, 32000)
            out[i * 2] = (boosted and 0xFF).toByte()
            out[i * 2 + 1] = ((boosted shr 8) and 0xFF).toByte()
        }
        return out
    }

    private fun wrapPcmAsWav(pcm: ByteArray, sampleRate: Int, channels: Int, bits: Int): ByteArray {
        val evenSize = pcm.size and -2
        val safePcm = if (evenSize == pcm.size) pcm else pcm.copyOfRange(0, evenSize)
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        val byteRate = sampleRate * channels * bits / 8
        header.put("RIFF".toByteArray())
        header.putInt(36 + safePcm.size)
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
        header.putInt(safePcm.size)
        return header.array() + safePcm
    }
}
