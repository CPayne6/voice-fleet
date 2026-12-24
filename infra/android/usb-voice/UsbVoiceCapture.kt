package com.voicefleet.app

import java.io.ByteArrayOutputStream

// Injectable microphone boundary: this function retains no samples after returning.
object UsbVoiceCapture {
    fun collect(session: PcmMicSession, shouldStop: () -> Boolean, active: () -> Boolean, ready: () -> Unit = {}): ByteArray {
        val pcm = ByteArrayOutputStream()
        val samples = ShortArray(1600)
        try {
            session.start()
            if (active()) ready()
            while (active() && !shouldStop() && pcm.size() < 320000) {
                val count = session.readPcm(samples)
                check(count > 0 && count <= samples.size) { "Bluetooth microphone unavailable." }
                for (i in 0 until minOf(count, (320000-pcm.size())/2)) {
                    val sample = samples[i].toInt()
                    pcm.write(sample and 255); pcm.write((sample shr 8) and 255)
                }
                samples.fill(0)
            }
            check(active()) { "Canceled." }
            return pcm.toByteArray()
        } finally { samples.fill(0); session.stopCapture() }
    }
}
