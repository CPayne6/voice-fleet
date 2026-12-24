package com.voicefleet.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRouting
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import android.os.Build
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

// Synthesized speech stays silent until the actual playback route is Bluetooth.
class BluetoothSpeechPlayback(private val context: Context) {
    @Volatile private var current: AudioTrack? = null
    fun cancel() { current?.let { runCatching { it.setVolume(0f); it.pause(); it.flush() } } }
    fun play(file: File, active: () -> Boolean) {
        val bytes=file.readBytes(); check(bytes.size in 44..2_000_000)
        val data=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        fun tag(i:Int)=String(bytes,i,4,Charsets.US_ASCII)
        check(tag(0)=="RIFF" && tag(8)=="WAVE")
        var offset=12;var rate=0;var channels=0;var start=0;var length=0
        while(offset+8<=bytes.size) {
            val size=data.getInt(offset+4);check(size>=0 && size<=bytes.size-offset-8)
            if(tag(offset)=="fmt ") { check(size>=16 && data.getShort(offset+8).toInt()==1 && data.getShort(offset+22).toInt()==16);channels=data.getShort(offset+10).toInt();rate=data.getInt(offset+12) }
            if(tag(offset)=="data") { start=offset+8;length=size;break }
            offset+=8+size+(size and 1)
        }
        check(channels in 1..2 && rate in 8000..48000 && length>0 && length%(2*channels)==0)
        val channel=if(channels==1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
        val buffer=maxOf(AudioTrack.getMinBufferSize(rate,channel,AudioFormat.ENCODING_PCM_16BIT),rate*channels)
        val audio=context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val player=AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()).setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setChannelMask(channel).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()).setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(buffer).build()
        current=player
        val lost=AtomicBoolean(false);val audible=AtomicBoolean(false);var selected:Int?=null
        fun bluetooth(device:AudioDeviceInfo?)=device!=null && device.type in listOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,AudioDeviceInfo.TYPE_BLUETOOTH_SCO,AudioDeviceInfo.TYPE_BLE_HEADSET)
        // API 36 exposes every routed output; fail closed if any is not Bluetooth.
        fun allBluetooth():Boolean {
            if(Build.VERSION.SDK_INT<36)return bluetooth(player.routedDevice)
            return runCatching {
                val routes=AudioTrack::class.java.getMethod("getRoutedDevices").invoke(player) as List<*>
                routes.isNotEmpty() && routes.all { it is AudioDeviceInfo && bluetooth(it) }
            }.getOrDefault(false)
        }
        val listener=AudioRouting.OnRoutingChangedListener {
            val route=player.routedDevice
            if(audible.get() && (!bluetooth(route) || route?.id!=selected || !allBluetooth())) { lost.set(true);runCatching { player.setVolume(0f);player.pause();player.flush() } }
        }
        try {
            check(player.state==AudioTrack.STATE_INITIALIZED)
            player.addOnRoutingChangedListener(listener,Handler(Looper.getMainLooper()))
            player.setVolume(0f);player.play()
            val silence=ByteArray(640*channels);var stable=0;var prior:Int?=null;var primed=0
            for (attempt in 0 until 80) {
                check(active() && audio.mode==AudioManager.MODE_IN_COMMUNICATION)
                val route=player.routedDevice
                stable=if(allBluetooth() && bluetooth(route) && route?.id==prior) stable+1 else if(allBluetooth() && bluetooth(route)) 1 else 0
                prior=route?.id
                if(stable>=3) { selected=route!!.id;break }
                if(attempt==12 && !bluetooth(route)) {
                    val preferred=audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { d -> d.type==AudioDeviceInfo.TYPE_BLE_HEADSET || d.type==AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                    if(preferred!=null)player.setPreferredDevice(preferred)
                }
                val n=player.write(silence,0,silence.size,AudioTrack.WRITE_BLOCKING);check(n>0);primed+=n
                Thread.sleep(20)
            }
            check(selected!=null && allBluetooth() && bluetooth(player.routedDevice) && player.routedDevice?.id==selected)
            audible.set(true);player.setVolume(1f)
            var written=0
            while(written<length) {
                val route=player.routedDevice
                check(active() && !lost.get() && allBluetooth() && bluetooth(route) && route?.id==selected)
                val n=player.write(bytes,start+written,minOf(4096,length-written),AudioTrack.WRITE_BLOCKING);check(n>0);written+=n
            }
            val deadline=System.nanoTime()+90_000_000_000L
            val totalFrames=(primed+written)/(channels*2)
            while(active() && !lost.get() && allBluetooth() && System.nanoTime()<deadline && player.playbackHeadPosition < totalFrames) Thread.sleep(30)
            check(player.playbackHeadPosition >= totalFrames)
            check(active() && !lost.get() && allBluetooth())
        } finally { audible.set(false);if(current===player)current=null;runCatching { player.setVolume(0f);player.stop();player.removeOnRoutingChangedListener(listener);player.release() };bytes.fill(0) }
    }
}
