package com.voicefleet.app
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.net.URL
import java.net.HttpURLConnection
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

private class FakeHttp(url:URL,private val wav:ByteArray,private val stalled:Boolean=false):HttpURLConnection(url) {
    val request=ByteArrayOutputStream();private val disconnected=CountDownLatch(1)
    override fun connect() {}
    override fun disconnect() { disconnected.countDown() }
    override fun usingProxy()=false
    override fun getOutputStream()=request
    override fun getResponseCode()=200
    override fun getContentType()="audio/wav"
    override fun getInputStream():java.io.InputStream {
        if(stalled) { disconnected.await(5,TimeUnit.SECONDS);throw IOException("disconnected") }
        return ByteArrayInputStream(wav)
    }
}
fun main() {
    val wav=ByteBuffer.allocate(46).order(ByteOrder.LITTLE_ENDIAN).apply {
        put("RIFF".toByteArray());putInt(38);put("WAVEfmt ".toByteArray());putInt(16);putShort(1);putShort(1);putInt(24000);putInt(48000);putShort(2);putShort(16);put("data".toByteArray());putInt(2);putShort(0)
    }.array()
    check(SpeechWav.valid(wav));check(!SpeechWav.valid(wav.copyOf(44)))
    var fallback=0
    check(SpeechChoice.choose({true},{wav},{fallback++;null})===wav && fallback==0)
    check(SpeechChoice.choose({true},{byteArrayOf(1)},{fallback++;wav})===wav && fallback==1)
    val voices=listOf(SpeechVoiceCandidate("low",true,false,true,100,10,"low"),SpeechVoiceCandidate("best",true,false,true,400,50,"best"),SpeechVoiceCandidate("fast",true,false,true,400,20,"fast"),SpeechVoiceCandidate("download",true,false,false,500,1,"download"),SpeechVoiceCandidate("network",true,true,true,500,1,"network"))
    check(SpeechVoiceRank.select(voices)==listOf("fast","best","low"))
    val startup=StartupSpeech();startup.finish(false);startup.finish(true);check(startup.result()==false)
    val started=StartupSpeech();started.finish(true);started.finish(false);check(started.result()==true)
    val queue=SpeechQueue<String>(3)
    check(queue.offer("blocked",true));check(queue.offer("finished",true));check(queue.offer("reply",false))
    check(!queue.offer("overflow",true));check(queue.hasReplies());check(queue.next()=="reply");check(queue.prependAlert("remaining blocked"));check(queue.next()=="remaining blocked");check(queue.next()=="blocked");check(queue.next()=="finished");check(queue.next()==null)
    check(SpeechParts.split("First sentence. Second sentence.")==listOf("First sentence.","Second sentence."))
    val lookahead=SpeechLookahead();val began=CountDownLatch(1);val release=CountDownLatch(1)
    val playing=java.util.concurrent.atomic.AtomicBoolean(true);val overlapped=java.util.concurrent.atomic.AtomicBoolean(false)
    val overlapStart=System.nanoTime()
    lookahead.start({true},{ began.countDown();release.await(2,TimeUnit.SECONDS);overlapped.set(playing.get());wav.copyOf() },{})
    check(began.await(1,TimeUnit.SECONDS));release.countDown();Thread.sleep(100);playing.set(false)
    check(overlapped.get());check(lookahead.take({true})!!.contentEquals(wav))
    val overlapMs=(System.nanoTime()-overlapStart)/1_000_000
    val canceled=java.util.concurrent.atomic.AtomicBoolean(false);val blocked=CountDownLatch(1)
    lookahead.start({!canceled.get()},{ blocked.countDown();Thread.sleep(5000);wav.copyOf() },{})
    check(blocked.await(1,TimeUnit.SECONDS));canceled.set(true);lookahead.cancel();check(lookahead.take({true})==null);lookahead.close()
    val fast=FakeHttp(URL("http://127.0.0.1:3219/speech"),wav)
    val begin=System.nanoTime();check(SpeechRemote(fast.url.toString(),{mapOf("Origin" to "https://owner.example.invalid")},{fast}).generate("test",{true})!!.contentEquals(wav))
    val fastMs=(System.nanoTime()-begin)/1_000_000
    check(fast.request.toString("UTF-8")=="{\"text\":\"test\"}")
    val slow=FakeHttp(URL("http://127.0.0.1:3219/speech"),wav,true)
    val start=System.nanoTime();check(runCatching { SpeechRemote(slow.url.toString(),{emptyMap()},{slow}).generate("test",{true}) }.isFailure)
    val slowMs=(System.nanoTime()-start)/1_000_000
    check(slowMs in 2000..5000)
    var valid=true
    check(SpeechChoice.choose({valid},{valid=false;wav},{error("must not fall back")})==null)
    println("Speech queue, selection and cancellation checks passed; fake request $fastMs ms, stalled deadline $slowMs ms, lookahead overlapped $overlapMs ms of fake playback")
}
