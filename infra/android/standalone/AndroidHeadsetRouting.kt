package com.voicefleet.app

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build

/** Android adapter only inventories routes; individual audio sessions own device selection. */
class AndroidHeadsetRouting(context: Context) : HeadsetRouting<AudioDeviceInfo> {
    private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    @Suppress("DEPRECATION")
    override fun isBluetoothCallActive(): Boolean = if (Build.VERSION.SDK_INT >= 31) {
        when (audio.communicationDevice?.type) {
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET -> true
            else -> false
        }
    } else audio.isBluetoothScoOn
    override fun bluetoothInputs(): List<HeadsetDevice<AudioDeviceInfo>> = audio.getDevices(AudioManager.GET_DEVICES_INPUTS)
        .filter { it.isSource && (it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET) }
        .map { HeadsetDevice(it.id, it.type, it) }
    override fun bluetoothOutputs(): List<HeadsetDevice<AudioDeviceInfo>> = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        .filter { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET }
        .map { HeadsetDevice(it.id, it.type, it) }
}
