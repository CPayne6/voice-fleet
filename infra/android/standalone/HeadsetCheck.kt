package com.voicefleet.app

import android.app.Activity
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRouting
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.sin

object HeadsetCheckRule {
    fun bluetooth(type: Int): Boolean = type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
        type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET
    fun mediaPriority(type: Int): Int = when (type) {
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> 3
        AudioDeviceInfo.TYPE_BLE_HEADSET -> 2
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> 1
        else -> 0
    }
    fun label(type: Int?): String = when (type) {
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "Bluetooth media"
        AudioDeviceInfo.TYPE_BLE_HEADSET -> "Bluetooth LE headset"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "Bluetooth call audio"
        null -> "settling"
        else -> "non-Bluetooth output"
    }
    fun matches(selected: Int, routed: Int?, type: Int?): Boolean =
        routed != null && type != null && selected == routed && bluetooth(type)
    class StableRoute {
        private var id: Int? = null
        private var type: Int? = null
        private var count = 0
        fun observe(nextId: Int?, nextType: Int?): Boolean {
            if (nextId == null || nextType == null || !bluetooth(nextType)) { id = null; type = null; count = 0; return false }
            if (id != nextId || type != nextType) { id = nextId; type = nextType; count = 1 } else count++
            return count >= 3
        }
    }
}

/** A user-triggered local media cue. It never opens a microphone or a network connection. */
class HeadsetCheck(backend: HeadsetOutput) : HeadsetOutput by HeadsetOutputController(backend) {
    constructor(activity: Activity, routing: HeadsetRouting<AudioDeviceInfo> = AndroidHeadsetRouting(activity), status: (String) -> Unit) :
        this(AndroidHeadsetOutput(activity, status, routing))
}

private class AndroidHeadsetOutput(private val activity: Activity, private val status: (String) -> Unit,
    private val routing: HeadsetRouting<AudioDeviceInfo>) : HeadsetOutput {
    private val running = AtomicBoolean(false)
    private val cancelled = AtomicBoolean(false)
    private fun report(text: String) = activity.runOnUiThread {
        if (!activity.isFinishing && !activity.isDestroyed) status(text)
    }
    override fun close() { cancelled.set(true) }
    override fun start() {
        if (!running.compareAndSet(false, true)) return
        cancelled.set(false)
        report("Preparing Bluetooth media route…")
        Thread {
            var track: AudioTrack? = null
            var listener: AudioRouting.OnRoutingChangedListener? = null
            var stage = "Preparing"
            try {
                val outputs = routing.bluetoothOutputs().map { it.handle }
                if (outputs.isEmpty()) throw IllegalStateException("No Bluetooth audio output. Connect your headset and enable media audio.")
                val rate = 16000
                val buffer = maxOf(AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), rate)
                val player = AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(buffer).build()
                track = player
                check(player.state == AudioTrack.STATE_INITIALIZED) { "Audio player unavailable." }
                val audible = AtomicBoolean(false)
                val routeLost = AtomicBoolean(false)
                var selectedId: Int? = null
                listener = AudioRouting.OnRoutingChangedListener {
                    val current = player.routedDevice
                    if (audible.get() && !HeadsetCheckRule.matches(selectedId ?: -1, current?.id, current?.type)) {
                        routeLost.set(true)
                        runCatching { player.setVolume(0f); player.pause(); player.flush() }
                    }
                }
                player.addOnRoutingChangedListener(listener, Handler(Looper.getMainLooper()))
                player.setVolume(0f)
                player.play()
                val silence = ShortArray(320)
                val stable = HeadsetCheckRule.StableRoute()
                var selected: AudioDeviceInfo? = null
                var lastType: Int? = null
                var preferred = false
                var written = 0L
                stage = "Settling"
                for (i in 0 until 80) {
                    check(!cancelled.get()) { "Headset check canceled." }
                    val route = player.routedDevice
                    lastType = route?.type
                    if (stable.observe(route?.id, route?.type)) { selected = route; break }
                    if (i == 12 && (route == null || !HeadsetCheckRule.bluetooth(route.type))) {
                        val candidate = outputs.maxByOrNull { HeadsetCheckRule.mediaPriority(it.type) }!!
                        preferred = player.setPreferredDevice(candidate)
                    }
                    val n = player.write(silence, 0, silence.size, AudioTrack.WRITE_BLOCKING)
                    check(n > 0) { "Silent audio priming failed." }; written += n
                    Thread.sleep(20)
                }
                val route = selected ?: throw IllegalStateException("Settling: ${HeadsetCheckRule.label(lastType)}${if (preferred) "; requested Bluetooth media" else ""}. No stable Bluetooth route.")
                selectedId = route.id
                report("Playing cue: ${HeadsetCheckRule.label(route.type)}")
                stage = "Playing"
                val cue = ShortArray(320) { i -> (sin(2.0 * PI * 880.0 * i / rate) * 6000).toInt().toShort() }
                player.setVolume(0.2f)
                audible.set(true)
                repeat(15) {
                    val current = player.routedDevice
                    check(!cancelled.get() && !routeLost.get() && HeadsetCheckRule.matches(route.id, current?.id, current?.type)) { "Playing: ${HeadsetCheckRule.label(current?.type)}; route changed, check stopped." }
                    val n = player.write(cue, 0, cue.size, AudioTrack.WRITE_BLOCKING)
                    check(n > 0) { "Cue write failed." }; written += n
                }
                val cueEnd = written
                val deadline = System.currentTimeMillis() + 3000
                while (player.playbackHeadPosition.toLong() < cueEnd) {
                    val current = player.routedDevice
                    check(!cancelled.get() && !routeLost.get() && HeadsetCheckRule.matches(route.id, current?.id, current?.type)) { "Playing: ${HeadsetCheckRule.label(current?.type)}; route changed, check stopped." }
                    check(System.currentTimeMillis() < deadline) { "Cue playback timed out." }
                    check(player.write(silence, 0, silence.size, AudioTrack.WRITE_BLOCKING) > 0) { "Audio drain failed." }
                }
                audible.set(false)
                player.setVolume(0f)
                report("Cue played on ${HeadsetCheckRule.label(route.type)}. Did you hear it?")
            } catch (error: SecurityException) { report("Allow nearby device access to check Bluetooth audio.") }
              catch (error: Exception) { report("$stage: ${error.message ?: "Headset check unavailable."}") }
            finally {
                listener?.let { item -> runCatching { track?.removeOnRoutingChangedListener(item) } }
                runCatching { track?.setVolume(0f); track?.stop(); track?.release() }
                running.set(false)
            }
        }.start()
    }
}
