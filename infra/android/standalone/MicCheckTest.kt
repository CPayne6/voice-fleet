package com.voicefleet.app

import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

fun main() {
    check(BluetoothMicRule.input(7,true) && BluetoothMicRule.input(26,true))
    check(!BluetoothMicRule.input(15,true) && !BluetoothMicRule.input(8,false))
    check(BluetoothMicRule.matches(4,4,7,true))
    check(!BluetoothMicRule.matches(4,4,15,true) && !BluetoothMicRule.matches(4,5,7,true))
    val opened = AtomicInteger(0)
    val cancelled = MicCheck(object: MicInput { override fun create(): MicSession { opened.incrementAndGet(); error("must not open") } }, {})
    cancelled.start(); Thread.sleep(50); cancelled.cancel(); Thread.sleep(1100); check(opened.get() == 0)
    val closed = AtomicInteger(0); val done = CountDownLatch(1); val seen = Collections.synchronizedList(mutableListOf<String>())
    val check = MicCheck(object: MicInput { override fun create(): MicSession = object: MicSession {
        var reads = 0
        override fun start() {}
        override fun readLevel(): MicReading { if (reads++ == 0) return MicReading("Bluetooth test microphone",42); throw IllegalStateException("fixture done") }
        override fun close() { closed.incrementAndGet() }
    } }, { text -> seen.add(text); if (text == "fixture done") done.countDown() })
    check.start(); check(done.await(5,TimeUnit.SECONDS)); check(seen.any { it.contains("peak 42%") }); check(closed.get() == 1)
    println("Injectable Bluetooth microphone checks passed")
}
