package com.voicefleet.app

private class FakePcm : PcmMicSession {
    var started=false;var stopped=false;var calls=0
    override fun start() { started=true }
    override fun readPcm(buffer:ShortArray):Int { calls++;buffer[0]=0x1234;buffer[1]=(-2).toShort();return 2 }
    override fun readLevel()=MicReading("fake",0)
    override fun stopCapture() { stopped=true }
    override fun close() {}
}
fun main() {
    val fake=FakePcm()
    var ready=false
    val result=UsbVoiceCapture.collect(fake,{fake.calls>=1},{true},{check(fake.started);ready=true})
    check(ready)
    check(fake.started && fake.stopped)
    check(result.contentEquals(byteArrayOf(0x34,0x12,0xfe.toByte(),0xff.toByte())))
    val cancelled=FakePcm()
    check(runCatching { UsbVoiceCapture.collect(cancelled,{false},{false},{error("Must not report ready after cancellation")}) }.isFailure)
    check(cancelled.stopped && cancelled.calls==0)
    val capped=FakePcm(); val data=UsbVoiceCapture.collect(capped,{false},{true})
    check(data.size==320000 && capped.stopped)
    println("USB PCM capture fake checks passed")
}
