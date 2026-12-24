package com.voicefleet.app

import android.content.Context
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.webkit.CookieManager
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

// Queue all notifications without overlap; user replies take precedence over queued updates.
class AndroidFleetSpeech(private val context:Context,private val tts:TextToSpeech?,private val offlineReady:()->Boolean,
    private val routeReady:()->Boolean,private val unavailable:()->Unit) {
    private data class Item(val origin:String,val text:String,val authorized:()->Boolean,val onComplete:()->Unit)
    private val executor=Executors.newSingleThreadExecutor()
    private val revision=AtomicLong()
    private val sequence=AtomicLong()
    private val player=BluetoothSpeechPlayback(context)
    private val lock=Any()
    private val queue=SpeechQueue<Item>(32)
    private var running=false
    @Volatile private var source:SpeechRemote?=null
    @Volatile private var synthesis:CompletableFuture<Boolean>?=null
    @Volatile private var synthesisId:String?=null
    init {
        context.cacheDir.listFiles()?.filter { it.name.startsWith("fleet-speech-") && it.name.endsWith(".wav") }?.forEach { it.delete() }
        tts?.setOnUtteranceProgressListener(object:UtteranceProgressListener(){
            override fun onStart(id:String?) {}
            override fun onDone(id:String?) { if(id==synthesisId)synthesis?.complete(true) }
            @Deprecated("Deprecated in Android") override fun onError(id:String?) { if(id==synthesisId)synthesis?.complete(false) }
        })
    }
    fun isSpeaking()=synchronized(lock) { running }
    fun stop() {
        revision.incrementAndGet()
        synchronized(lock) { queue.clear();running=false }
        player.cancel();synthesisId=null;synthesis?.cancel(true);tts?.stop();source?.cancel()
    }
    fun speak(origin:String,text:String,proactive:Boolean=false,onComplete:()->Unit={},authorized:()->Boolean) {
        if(text.isBlank() || text.codePointCount(0,text.length)>500 || !authorized())return
        val ticket=revision.get()
        var launch=false;var accepted=false
        synchronized(lock) {
            if(revision.get()==ticket) {
                accepted=queue.offer(Item(origin,text,authorized,onComplete),proactive)
                if(accepted && !running) { running=true;launch=true }
            }
        }
        if(!accepted) { if(revision.get()==ticket && authorized())unavailable();return }
        if(launch)executor.execute { drain(ticket) }
    }
    private fun drain(ticket:Long) {
        while(revision.get()==ticket) {
            val item=synchronized(lock) {
                if(revision.get()!=ticket)null else queue.next().also { if(it==null)running=false }
            } ?: return
            val valid={revision.get()==ticket && item.authorized() && routeReady() && !Thread.currentThread().isInterrupted}
            var file:File?=null;var success=false
            try {
                check(valid())
                file=File.createTempFile("fleet-speech-",".wav",context.cacheDir)
                val localFile=file
                val remote=SpeechRemote(item.origin+"/api/voice/speech",headers={
                    mapOf("Origin" to item.origin,"Cookie" to CookieManager.getInstance().getCookie(item.origin+"/api/voice/speech").orEmpty())
                });source=remote
                for((index,part) in SpeechParts.split(item.text).withIndex()) {
                    check(valid())
                    val audio=SpeechChoice.choose(valid,{remote.generate(part,valid)},{
                        if(!offlineReady() || tts==null)return@choose null
                        val future=CompletableFuture<Boolean>();synthesis=future
                        val id="fleet-speech-$ticket-${sequence.incrementAndGet()}-$index";synthesisId=id
                        check(tts.synthesizeToFile(part,Bundle(),localFile,id)==TextToSpeech.SUCCESS)
                        check(future.get(20,TimeUnit.SECONDS));check(localFile.length()<=1_572_864)
                        if(valid())localFile.readBytes() else null
                    }) ?: throw IllegalStateException("Speech unavailable")
                    try { if(valid())localFile.writeBytes(audio) } finally { audio.fill(0) }
                    check(valid());player.play(localFile,valid)
                }
                success=true
                item.onComplete()
            } catch (_:Exception) { /* canceled, unavailable, or route changed */ }
            finally { file?.delete();source=null;synthesis=null;synthesisId=null }
            if(!success && revision.get()==ticket && item.authorized()) { unavailable();return }
        }
    }
    fun close() { stop();executor.shutdownNow() }
}
