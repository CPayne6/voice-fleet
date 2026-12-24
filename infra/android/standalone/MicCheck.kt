package com.voicefleet.app

import java.util.concurrent.atomic.AtomicBoolean

/** The UI depends only on this boundary; platform capture is supplied by the app. */
interface MicInput { fun create(): MicSession }
interface MicSession { fun start(); fun readLevel(): MicReading; fun close() }
interface PcmMicSession : MicSession { fun readPcm(buffer: ShortArray): Int; fun stopCapture() }
data class MicReading(val route: String, val peak: Int)

class MicCheck(private val input: MicInput, private val report: (String) -> Unit) {
    private val running = AtomicBoolean(false)
    private val cancelled = AtomicBoolean(false)
    private val lock = Any()
    private var current: MicSession? = null
    fun cancel() {
        cancelled.set(true)
        synchronized(lock) { current?.close(); current = null }
    }
    fun start() {
        if (!running.compareAndSet(false, true)) return
        cancelled.set(false)
        Thread {
            var session: MicSession? = null
            try {
                for (n in 3 downTo 1) {
                    if (cancelled.get()) return@Thread
                    report("Microphone check starts in $n…")
                    Thread.sleep(1000)
                }
                if (cancelled.get()) return@Thread
                report("Connecting Bluetooth microphone…")
                session = input.create()
                synchronized(lock) {
                    if (cancelled.get()) { session.close(); return@Thread }
                    current = session
                }
                session.start()
                val deadline = System.nanoTime() + 5_000_000_000L
                var peak = 0
                while (!cancelled.get() && System.nanoTime() < deadline) {
                    val reading = session.readLevel()
                    peak = maxOf(peak, reading.peak.coerceIn(0,100))
                    val seconds = ((deadline - System.nanoTime()).coerceAtLeast(0) / 1_000_000_000L + 1).coerceAtMost(5)
                    report("Listening on ${reading.route} · ${seconds}s · peak $peak%")
                }
                if (!cancelled.get()) report("Bluetooth microphone check complete · peak $peak%. No audio saved.")
            } catch (e: Exception) {
                if (!cancelled.get()) report(e.message ?: "Bluetooth microphone check unavailable.")
            } finally {
                synchronized(lock) { session?.close(); if (current === session) current = null }
                running.set(false)
            }
        }.start()
    }
}
