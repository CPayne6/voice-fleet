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
    fun matches(selected: Int, routed: Int?, type: Int?): Boolean =
        routed != null && type != null && selected == routed && bluetooth(type)
}

/** A user-triggered local media cue. It never opens a microphone or a network connection. */
class HeadsetCheck(private val activity: Activity, private val status: (String) -> Unit) {
    private val running = AtomicBoolean(false)
    private val cancelled = AtomicBoolean(false)
    private fun report(text: String) = activity.runOnUiThread {
        if (!activity.isFinishing && !activity.isDestroyed) status(text)
    }
    fun close() { cancelled.set(true) }
    fun start() {
        if (!running.compareAndSet(false, true)) return
        cancelled.set(false)
        report("Checking Bluetooth audio route…")
        Thread {
            var track: AudioTrack? = null
            var routeListener: AudioRouting.OnRoutingChangedListener? = null
            try {
                val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                val device = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { HeadsetCheckRule.bluetooth(it.type) }
                    ?: throw IllegalStateException("Connect a Bluetooth headset with media audio, then try again.")
                val rate = 16000
                val buffer = maxOf(AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT), rate)
                val player = AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(buffer).build()
                track = player
                check(player.state == AudioTrack.STATE_INITIALIZED && player.setPreferredDevice(device)) { "Bluetooth audio route unavailable." }
                player.setVolume(0f)
                player.play()
                val silence = ShortArray(320)
                var matched = false
                repeat(30) {
                    if (cancelled.get()) throw IllegalStateException("Headset check canceled.")
                    val current = player.routedDevice
                    if (HeadsetCheckRule.matches(device.id, current?.id, current?.type)) { matched = true; return@repeat }
                    if (!matched) { player.write(silence, 0, silence.size, AudioTrack.WRITE_BLOCKING); Thread.sleep(30) }
                }
                check(matched) { "Bluetooth media route unavailable. Check the headset settings and try again." }
                val routeLost = AtomicBoolean(false)
                routeListener = AudioRouting.OnRoutingChangedListener {
                    val current = player.routedDevice
                    if (!HeadsetCheckRule.matches(device.id, current?.id, current?.type)) {
                        routeLost.set(true)
                        runCatching { player.setVolume(0f); player.pause(); player.flush() }
                    }
                }
                player.addOnRoutingChangedListener(routeListener, Handler(Looper.getMainLooper()))
                val cue = ShortArray(160) { i -> (sin(2.0 * PI * 880.0 * i / rate) * 6000).toInt().toShort() }
                player.setVolume(0.2f)
                repeat(30) {
                    val current = player.routedDevice
                    check(!cancelled.get() && !routeLost.get() && HeadsetCheckRule.matches(device.id, current?.id, current?.type)) { "Bluetooth route changed; check stopped." }
                    check(player.write(cue, 0, cue.size, AudioTrack.WRITE_BLOCKING) > 0) { "Audio check could not play." }
                }
                repeat(18) {
                    val current = player.routedDevice
                    check(!cancelled.get() && !routeLost.get() && HeadsetCheckRule.matches(device.id, current?.id, current?.type)) { "Bluetooth route changed; check stopped." }
                    Thread.sleep(20)
                }
                report("Bluetooth cue played. Did you hear it?")
            } catch (error: SecurityException) { report("Allow nearby device access to check Bluetooth audio.") }
              catch (error: Exception) { report(error.message ?: "Headset check unavailable.") }
            finally {
                routeListener?.let { listener -> runCatching { track?.removeOnRoutingChangedListener(listener) } }
                runCatching { track?.setVolume(0f); track?.stop(); track?.release() }
                running.set(false)
            }
        }.start()
    }
}
