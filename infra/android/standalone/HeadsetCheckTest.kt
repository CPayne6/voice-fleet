package com.voicefleet.app
fun main() {
    check(HeadsetCheckRule.bluetooth(7) && HeadsetCheckRule.bluetooth(8) && HeadsetCheckRule.bluetooth(26))
    check(!HeadsetCheckRule.bluetooth(2))
    check(HeadsetCheckRule.mediaPriority(8) > HeadsetCheckRule.mediaPriority(7))
    check(HeadsetCheckRule.mediaPriority(26) > HeadsetCheckRule.mediaPriority(7))
    val stable = HeadsetCheckRule.StableRoute()
    check(!stable.observe(null,null)); check(!stable.observe(1,2)); check(!stable.observe(2,8))
    check(!stable.observe(2,8)); check(stable.observe(2,8))
    check(!stable.observe(null,null)); check(!stable.observe(2,8)); check(!stable.observe(3,26)); check(!stable.observe(3,26)); check(stable.observe(3,26))
    check(HeadsetCheckRule.matches(3,3,26)); check(!HeadsetCheckRule.matches(3,4,26)); check(!HeadsetCheckRule.matches(3,3,2)); check(!HeadsetCheckRule.matches(3,null,null))
    check(!HeadsetCheckRule.label(8).contains('3'))
    println("Headset media route checks passed")
}
