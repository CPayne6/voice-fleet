package com.voicefleet.app

/** Platform-independent route inventory. Handles belong to the implementing platform. */
data class HeadsetDevice<T>(val id: Int, val type: Int, val handle: T)
interface HeadsetRouting<T> {
    fun isBluetoothCallActive(): Boolean
    fun bluetoothInputs(): List<HeadsetDevice<T>>
    fun bluetoothOutputs(): List<HeadsetDevice<T>>
}

/** Selection only chooses a candidate; each audio session must verify its actual route. */
object HeadsetRouteSelection {
    fun <T> input(routing: HeadsetRouting<T>, preferredType: Int): HeadsetDevice<T>? =
        routing.bluetoothInputs().firstOrNull { it.type == preferredType }
}

/** The live call consults the current injected route before sending or playing cues. */
class HeadsetCallRoute<T>(private val routing: () -> HeadsetRouting<T>) {
    fun connected(): Boolean = routing().isBluetoothCallActive()
}

/** A local output check can be replaced with a fake without opening audio hardware. */
interface HeadsetOutput {
    fun start()
    fun close()
}
class HeadsetOutputController(private val output: HeadsetOutput) : HeadsetOutput {
    private var closed = false
    override fun start() { if (!closed) output.start() }
    override fun close() { if (!closed) { closed = true; output.close() } }
}
