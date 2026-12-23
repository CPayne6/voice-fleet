package com.voicefleet.app

private class FakeRoutes : HeadsetRouting<String> {
    var connected = false
    override fun isBluetoothCallActive() = connected
    override fun bluetoothInputs() = listOf(HeadsetDevice(4, 7, "input"))
    override fun bluetoothOutputs() = listOf(HeadsetDevice(5, 8, "output"))
}
private class FakeOutput : HeadsetOutput {
    var starts = 0
    var closes = 0
    override fun start() { starts++ }
    override fun close() { closes++ }
}
fun main() {
    val routes = FakeRoutes()
    val callRoute = HeadsetCallRoute { routes }
    check(!callRoute.connected())
    routes.connected = true
    check(callRoute.connected())
    routes.connected = false
    check(!callRoute.connected())
    check(HeadsetRouteSelection.input(routes, 7)?.handle == "input")
    check(HeadsetRouteSelection.input(routes, 26) == null)
    check(routes.bluetoothOutputs().single().handle == "output")
    val fake = FakeOutput()
    val output = HeadsetOutputController(fake)
    output.start(); output.close(); output.close(); output.start()
    check(fake.starts == 1 && fake.closes == 1)
    println("Headset routing injection checks passed")
}
