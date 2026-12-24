package com.voicefleet.app

import java.io.ByteArrayOutputStream

// Injectable microphone boundary: this function retains no samples after returning.
object UsbVoiceCapture {
    fun collect(session: PcmMicSession, shouldStop: () -> Boolean, active: () -> Boolean, ready: () -> Unit = {}): ByteArray {
        val pcm = ByteArrayOutputStream()
        val samples = ShortArray(1600)
        var captured=0
        try {
            session.start()
            if (active()) ready()
            pcm.write(ByteArray(6400)) // 200 ms of silent pre-roll for transcription.
            while (active() && !shouldStop() && captured < 320000) {
                val count = session.readPcm(samples)
                check(count > 0 && count <= samples.size) { "Bluetooth microphone unavailable." }
                for (i in 0 until minOf(count, (320000-captured)/2)) {
                    val sample = samples[i].toInt()
                    pcm.write(sample and 255); pcm.write((sample shr 8) and 255);captured+=2
                }
                samples.fill(0)
            }
            check(active()) { "Canceled." }
            check(captured>0) { "No audio captured." }
            pcm.write(ByteArray(9600)) // 300 ms of silent tail.
            return pcm.toByteArray()
        } finally { samples.fill(0); session.stopCapture() }
    }
}
