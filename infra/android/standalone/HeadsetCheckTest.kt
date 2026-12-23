package com.voicefleet.app
fun main() {
    check(HeadsetCheckRule.bluetooth(7)) // Bluetooth SCO
    check(HeadsetCheckRule.bluetooth(8)) // Bluetooth A2DP
    check(HeadsetCheckRule.bluetooth(26)) // Bluetooth LE headset
    check(!HeadsetCheckRule.bluetooth(2)) // device speaker
    check(HeadsetCheckRule.matches(3,3,8))
    check(!HeadsetCheckRule.matches(3,4,8))
    check(!HeadsetCheckRule.matches(3,3,2))
    check(!HeadsetCheckRule.matches(3,null,null))
    println("Headset output route checks passed")
}
