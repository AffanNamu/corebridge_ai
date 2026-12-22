package com.corebridgetechs.phonevoice

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.nio.FloatBuffer
import java.nio.LongBuffer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** Runs ARO's speech model with ONNX Runtime, one sentence at a time, outside the main thread. */
class AroPhoneVoicePlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private lateinit var channel: MethodChannel
    private lateinit var work: ExecutorService
    private val main = Handler(Looper.getMainLooper())
    private var session: OrtSession? = null
    private val lock = Any()
    private var running: OrtSession.RunOptions? = null

    // Playing, on the main thread.
    private var track: AudioTrack? = null
    private var frames = 0
    private var playing: MethodChannel.Result? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        work = Executors.newSingleThreadExecutor()
        channel = MethodChannel(binding.binaryMessenger, "aro_phone_voice")
        channel.setMethodCallHandler(this)
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel.setMethodCallHandler(null)
        played(false)
        stop()
        work.execute { close() }
        work.shutdown()
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "load" -> {
                val path = call.argument<String>("path")!!
                val threads = call.argument<Int>("threads")!!
                inOrder(result, "load") {
                    // ONNX Runtime needs Android 7; the app itself also runs on Android 6.
                    check(Build.VERSION.SDK_INT >= 24) { "needs Android 7" }
                    close()
                    OrtSession.SessionOptions().use { o ->
                        o.setIntraOpNumThreads(threads)
                        o.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
                        o.addConfigEntry("session.intra_op.allow_spinning", "0")
                        session = OrtEnvironment.getEnvironment().createSession(path, o)
                    }
                    null
                }
            }
            "say" -> {
                val sounds = call.argument<LongArray>("sounds")!!
                val style = call.argument<FloatArray>("style")!!
                val speed = call.argument<Double>("speed")!!.toFloat()
                inOrder(result, "say") { say(sounds, style, speed) }
            }
            "play" -> play(call.argument<FloatArray>("wave")!!, result)
            "silence" -> {
                played(false)
                result.success(null)
            }
            "goOn" -> {
                track?.play()
                result.success(null)
            }
            "where" -> result.success(listOf(heard(), track?.playState == AudioTrack.PLAYSTATE_PLAYING))
            "stop" -> {
                stop()
                result.success(null)
            }
            "close" -> {
                stop()
                inOrder(result, "close") { close(); null }
            }
            else -> result.notImplemented()
        }
    }

    private fun inOrder(result: MethodChannel.Result, name: String, job: () -> Any?) = work.execute {
        // An Error (too little memory) must not end the app either.
        val answer = runCatching(job)
        main.post { answer.fold({ result.success(it) }, { result.error(name, it.message, null) }) }
    }

    private fun say(sounds: LongArray, style: FloatArray, speed: Float): Map<String, FloatArray> {
        val s = session ?: error("not loaded")
        val env = OrtEnvironment.getEnvironment()
        val options = OrtSession.RunOptions()
        synchronized(lock) { running = options }
        try {
            OnnxTensor.createTensor(env, LongBuffer.wrap(sounds), longArrayOf(1, sounds.size.toLong())).use { a ->
                OnnxTensor.createTensor(env, FloatBuffer.wrap(style), longArrayOf(1, 256)).use { b ->
                    OnnxTensor.createTensor(env, FloatBuffer.wrap(floatArrayOf(speed)), longArrayOf(1)).use { c ->
                        s.run(mapOf("input_ids" to a, "style" to b, "speed" to c), setOf("waveform", "durations"), options).use { out ->
                            fun numbers(name: String): FloatArray {
                                val buffer = (out.get(name).get() as OnnxTensor).floatBuffer
                                return FloatArray(buffer.remaining()).also { buffer.get(it) }
                            }
                            return mapOf("wave" to numbers("waveform"), "lengths" to numbers("durations"))
                        }
                    }
                }
            }
        } finally {
            synchronized(lock) { running = null }
            options.close()
        }
    }

    private fun play(wave: FloatArray, result: MethodChannel.Result) {
        played(false)
        try {
            val samples = ShortArray(wave.size) { (wave[it].coerceIn(-1f, 1f) * 32767).toInt().toShort() }
            val t = AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(24000).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(samples.size * 2)
                .build()
            track = t
            frames = samples.size
            t.write(samples, 0, samples.size)
            t.setPlaybackPositionUpdateListener(object : AudioTrack.OnPlaybackPositionUpdateListener {
                override fun onMarkerReached(a: AudioTrack) {
                    if (a === track) played(true)
                }

                override fun onPeriodicNotification(a: AudioTrack) = Unit
            }, main)
            t.notificationMarkerPosition = samples.size
            t.play()
            playing = result
        } catch (e: Exception) {
            track?.release()
            track = null
            result.error("play", e.message, null)
        }
    }

    private fun played(whole: Boolean) {
        track?.run {
            setPlaybackPositionUpdateListener(null)
            runCatching { pause() }
            release()
        }
        track = null
        playing?.success(whole)
        playing = null
    }

    /** The moment that comes out of the speaker or the headphones, in seconds. */
    private fun heard(): Double {
        val t = track ?: return 0.0
        val stamp = AudioTimestamp()
        val at = if (t.getTimestamp(stamp)) stamp.framePosition + (System.nanoTime() - stamp.nanoTime) * 24000.0 / 1e9 else t.playbackHeadPosition.toDouble()
        return at.coerceIn(0.0, frames.toDouble()) / 24000
    }

    private fun stop() = synchronized(lock) { running?.setTerminate(true) }

    private fun close() {
        session?.close()
        session = null
    }
}
