package com.voicefleet.app
fun main() {
    val guard = OwnerGuard(); val a = "a".repeat(64); val b = "b".repeat(64)
    check(guard.update(null, null) == null)
    val first = guard.update("https://fleet.example", a)!!
    val renewal = guard.begin(); check(!guard.valid(first))
    check(guard.finish(renewal, "https://fleet.example", a) == first)
    val stale = guard.begin(); guard.update(null, null)
    check(guard.finish(stale, "https://fleet.example", a) == null)
    val firstAgain = guard.update("https://fleet.example", a)!!
    check(guard.update("https://fleet.example", a) == firstAgain) // token renewal, same owner
    val second = guard.update("https://fleet.example", b)!!
    check(!guard.valid(firstAgain) && guard.valid(second)) // late A reads, writes and speech rejected
    check(guard.update("https://fleet.example", null) == null && !guard.valid(second)) // logout
    val again = guard.update("https://fleet.example", a)!!
    check(!guard.valid(first) && guard.valid(again)) // old A callbacks stay invalid after sign-in
    check(guard.update("https://fleet.example", "invalid") == null && !guard.valid(again))
    println("Owner isolation checks passed")
}
