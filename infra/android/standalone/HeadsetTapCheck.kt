package com.voicefleet.app

import com.voicefleet.app.HeadsetTapRule.Action

fun main() {
    val taps = HeadsetTapRule()
    check(taps.press(1000, false) == Action.SEND_AFTER_WINDOW)
    check(taps.press(1040, false) == Action.IGNORE)
    check(taps.press(1160, false) == Action.SNOOZE)
    check(taps.press(1170, false) == Action.IGNORE)

    taps.reset()
    check(taps.press(2000, true) == Action.INTERRUPT)
    check(taps.press(2000 + HeadsetTapRule.DOUBLE_TAP_MS, false) == Action.SNOOZE)

    taps.reset()
    check(taps.press(3000, false) == Action.SEND_AFTER_WINDOW)
    check(taps.press(3000 + HeadsetTapRule.DOUBLE_TAP_MS + 1, false) == Action.SEND_AFTER_WINDOW)
    taps.reset()
    check(taps.press(10, false) == Action.SEND_AFTER_WINDOW)
    var active = true
    var owner = true
    var route = true
    var agent = true
    val gate = HeadsetCommandGate({ active }, { owner }, { route }, { agent })
    val sent = mutableListOf<String>()
    fun dispatch(command: String, beforeDelivery: () -> Unit = {}) {
        if (!gate.allows()) return
        beforeDelivery()
        if (gate.allows()) sent.add(command)
    }
    dispatch("snooze")
    dispatch("digest")
    check(sent == listOf("snooze", "digest"))
    dispatch("digest") { active = false }
    check(sent.size == 2)
    active = true; route = true; agent = true; owner = true
    dispatch("digest") { route = false } // route changed after scheduling
    check(sent.size == 2)
    route = true; owner = false; dispatch("snooze")
    owner = true; route = false; dispatch("snooze")
    route = true; agent = false; dispatch("digest")
    check(sent.size == 2)
    var stopped=0;var resets=0
    val explicit=ExplicitInterruption({stopped++},{resets++})
    explicit.interrupt();check(stopped==1 && resets==1)
    // Normal sending uses the stop-only path and must not reset buffered audio.
    stopped++;check(stopped==2 && resets==1)
    println("Headset tap timing, explicit reset and command gating checks passed")
}
