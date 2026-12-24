package com.voicefleet.app

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRouting
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

object BluetoothMicRule {
    fun input(type: Int, isSource: Boolean): Boolean = isSource &&
        (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET)
    fun matches(expected: Int?, actual: Int?, type: Int?, isSource: Boolean): Boolean =
        expected != null && expected == actual && type != null && input(type, isSource)
}
class AndroidMicInput(private val context: Context, private val routing: HeadsetRouting<AudioDeviceInfo> = AndroidHeadsetRouting(context)) : MicInput {
    override fun create(): MicSession = AndroidMicSession(context, routing)
}
private class AndroidMicSession(context: Context, private val routing: HeadsetRouting<AudioDeviceInfo>) : PcmMicSession {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val closed = AtomicBoolean(false)
    @Volatile private var recorder: AudioRecord? = null
    private var selected: AudioDeviceInfo? = null
    private var previousMode = AudioManager.MODE_NORMAL
    private var modeChanged = false
    private var scoStarted = false
    private var previousDevice: AudioDeviceInfo? = null
    private var preferredType = AudioDeviceInfo.TYPE_BLUETOOTH_SCO
    private var listener: AudioRouting.OnRoutingChangedListener? = null
    private val routeConfirmed = AtomicBoolean(false)
    private val routeLost = AtomicBoolean(false)
    private val samples = ShortArray(1600)
    private fun bluetoothInput(device: AudioDeviceInfo?) = device != null && BluetoothMicRule.input(device.type, device.isSource)
    private fun label(type: Int) = if (type == AudioDeviceInfo.TYPE_BLE_HEADSET) "Bluetooth LE microphone" else "Bluetooth call microphone"
    override fun start() {
        check(!closed.get()) { "Microphone check canceled." }
        synchronized(this) {
            check(!closed.get()) { "Microphone check canceled." }
            previousMode = audio.mode
            check(previousMode == AudioManager.MODE_NORMAL) { "End the current call or audio session, then retry." }
            if (Build.VERSION.SDK_INT >= 31) previousDevice = audio.communicationDevice
            audio.mode = AudioManager.MODE_IN_COMMUNICATION; modeChanged = true
            if (Build.VERSION.SDK_INT >= 31) {
                val device = audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLE_HEADSET }
                    ?: audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                    ?: throw IllegalStateException("No Bluetooth call microphone. Connect a headset with call audio enabled.")
                preferredType = device.type
                check(audio.setCommunicationDevice(device)) { "Bluetooth call route could not be selected." }
            } else {
                @Suppress("DEPRECATION") audio.startBluetoothSco()
                scoStarted = true
                @Suppress("DEPRECATION") audio.isBluetoothScoOn = true
            }
        }
        val deadline = SystemClock.elapsedRealtime() + 5000
        var device: AudioDeviceInfo? = null
        while (!closed.get() && SystemClock.elapsedRealtime() < deadline) {
            val candidate = HeadsetRouteSelection.input(routing, preferredType)
            device = candidate?.handle?.takeIf { bluetoothInput(it) && it.id == candidate.id && it.type == candidate.type }
            if (device != null) break
            Thread.sleep(100)
        }
        check(!closed.get()) { "Microphone check canceled." }
        selected = device ?: throw IllegalStateException("Bluetooth microphone unavailable. Enable headset call audio and retry.")
        val min = AudioRecord.getMinBufferSize(16000,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT)
        check(min > 0) { "Microphone format unavailable." }
        val capture = AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
            .setAudioFormat(AudioFormat.Builder().setSampleRate(16000).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(maxOf(min,6400)).build()
        synchronized(this) {
            if (closed.get()) { capture.release(); throw IllegalStateException("Microphone check canceled.") }
            recorder = capture
            check(capture.state == AudioRecord.STATE_INITIALIZED && capture.setPreferredDevice(selected)) { "Bluetooth microphone route unavailable." }
            val routeListener = AudioRouting.OnRoutingChangedListener {
                val route = capture.routedDevice
                if (routeConfirmed.get() && (!bluetoothInput(route) || route?.id != selected?.id)) {
                    routeLost.set(true)
                    runCatching { capture.stop() }
                }
            }
            listener = routeListener
            capture.addOnRoutingChangedListener(routeListener, Handler(Looper.getMainLooper()))
            capture.startRecording()
            check(capture.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "Microphone could not start." }
        }
        val routeDeadline = SystemClock.elapsedRealtime() + 4000
        var stable = 0
        while (!closed.get() && SystemClock.elapsedRealtime() < routeDeadline) {
            val route = capture.routedDevice
            stable = if (bluetoothInput(route) && route?.id == selected?.id) stable + 1 else 0
            if (stable >= 3) { routeConfirmed.set(true); return }
            Thread.sleep(100)
        }
        throw IllegalStateException("Bluetooth input route did not settle. Check headset call audio.")
    }
    override fun readPcm(buffer: ShortArray): Int {
        val capture = recorder ?: throw IllegalStateException("Microphone unavailable.")
        fun valid(): Boolean { val route = capture.routedDevice; return !routeLost.get() && BluetoothMicRule.matches(selected?.id, route?.id, route?.type, route?.isSource == true) }
        check(!closed.get() && valid()) { "Bluetooth microphone route changed; check stopped." }
        val count = capture.read(buffer,0,buffer.size,AudioRecord.READ_BLOCKING)
        if (closed.get() || !valid()) { buffer.fill(0); throw IllegalStateException("Bluetooth microphone route changed; check stopped.") }
        check(count > 0) { "Microphone input unavailable." }
        return count
    }
    override fun readLevel(): MicReading {
        val count = readPcm(samples)
        var peak = 0
        for (i in 0 until count) peak = maxOf(peak, abs(samples[i].toInt()))
        samples.fill(0)
        return MicReading(label(selected!!.type), (peak * 100 / 32768).coerceIn(0,100))
    }
    @Synchronized override fun stopCapture() { recorder?.let { runCatching { it.stop() } } }
    @Synchronized override fun close() {
        if (!closed.compareAndSet(false,true)) return
        recorder?.let { capture -> listener?.let { runCatching { capture.removeOnRoutingChangedListener(it) } }; runCatching { capture.stop() }; runCatching { capture.release() } }
        recorder = null; samples.fill(0)
        if (modeChanged) {
            if (Build.VERSION.SDK_INT >= 31) {
                runCatching { if (previousDevice != null) audio.setCommunicationDevice(previousDevice!!) else audio.clearCommunicationDevice() }
            } else if (scoStarted) {
                @Suppress("DEPRECATION") runCatching { audio.stopBluetoothSco(); audio.isBluetoothScoOn = false }
            }
            audio.mode = previousMode
        }
    }
}
