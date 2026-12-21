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
    println("Headset tap timing checks passed")
}
