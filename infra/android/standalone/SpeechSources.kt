package com.voicefleet.app

import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.Future

object SpeechWav {
    fun valid(bytes:ByteArray):Boolean = runCatching {
        if(bytes.size !in 44..1_572_864)return false
        val b=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        fun tag(at:Int)=String(bytes,at,4,Charsets.US_ASCII)
        if(tag(0)!="RIFF" || tag(8)!="WAVE" || b.getInt(4)!=bytes.size-8)return false
        var pos=12;var format=false;var sound=false;var seenFormat=false;var seenSound=false
        while(pos+8<=bytes.size){
            val size=b.getInt(pos+4);if(size<0 || size>bytes.size-pos-8)return false
            if(tag(pos)=="fmt ") { if(seenFormat)return false;seenFormat=true;format=size>=16 && b.getShort(pos+8).toInt()==1 && b.getShort(pos+10).toInt()==1 && b.getInt(pos+12)==24000 && b.getInt(pos+16)==48000 && b.getShort(pos+20).toInt()==2 && b.getShort(pos+22).toInt()==16 }
            if(tag(pos)=="data") { if(seenSound)return false;seenSound=true;sound=size>0 && size%2==0 }
            pos+=8+size+(size and 1)
        }
        format && sound && pos==bytes.size
    }.getOrDefault(false)
}

// Sources and validity checks are injected so cancellation and fallback can be tested without audio.
object SpeechChoice {
    fun choose(valid:()->Boolean,remote:()->ByteArray?,fallback:()->ByteArray?):ByteArray? {
        if(!valid())return null
        val audio=try { remote()?.let { if(SpeechWav.valid(it)) it else { it.fill(0); null } } } catch (_:Exception) { null }
        if(!valid()) { audio?.fill(0);return null }
        if(audio!=null)return audio
        val local=try { fallback() } catch (_:Exception) { null }
        if(!valid()) { local?.fill(0);return null }
        return local
    }
}

// A session-local circuit avoids repeatedly waiting on a disabled or slow engine.
class SpeechCircuit(private val now:()->Long={System.nanoTime()/1_000_000},private val cooldownMs:Long=30_000) {
    private var retryAt=0L
    private var generation=0L
    @Synchronized fun token()=generation
    @Synchronized fun reset() { generation++;retryAt=0L }
    @Synchronized fun current(token:Long)=generation==token
    @Synchronized fun allowed(token:Long)=generation==token && now()>=retryAt
    @Synchronized fun failed(token:Long) { if(generation==token)retryAt=now()+cooldownMs }
    @Synchronized fun succeeded(token:Long) { if(generation==token)retryAt=0L }
}

// Once an offline voice is used, this reply stays offline across all remaining parts.
class SpeechReplyRemote(private val circuit:SpeechCircuit) {
    private val token=circuit.token()
    @Volatile private var offline=false
    fun isOffline()=offline
    fun offlineSelected() { if(current())offline=true }
    fun current()=circuit.current(token)
    fun fetch(valid:()->Boolean,offlineAvailable:()->Boolean,request:()->ByteArray?):ByteArray? {
        if(!valid() || !current() || offline)return null
        if(!circuit.allowed(token) && offlineAvailable()) { offline=true;return null }
        val audio=try { request() } catch (_:Exception) { null }
        if(!valid() || !current()) { audio?.fill(0);return null }
        if(audio!=null && SpeechWav.valid(audio)) { circuit.succeeded(token);return audio }
        audio?.fill(0);circuit.failed(token)
        if(offlineAvailable())offline=true
        return null
    }
}

object SpeechParts {
    fun split(text:String):List<String> {
        val result=mutableListOf<String>();var remaining=text.trim()
        while(remaining.isNotEmpty()) {
            val endSentence=(0 until minOf(180,remaining.length)).firstOrNull { remaining[it] in ".!?" && (it+1==remaining.length || remaining[it+1].isWhitespace()) }
            var end=when { endSentence!=null -> endSentence+1; remaining.length<=180 -> remaining.length; else -> remaining.lastIndexOf(' ',179).takeIf { it>0 } ?: 180 }
            if(end<remaining.length && Character.isHighSurrogate(remaining[end-1]))end--
            result.add(remaining.substring(0,end).trim());remaining=remaining.substring(end).trim()
        }
        return result
    }
}

data class SpeechVoiceCandidate<T>(val value:T,val english:Boolean,val network:Boolean,val installed:Boolean,val quality:Int,val latency:Int,val name:String)
object SpeechVoiceRank {
    fun <T> select(candidates:List<SpeechVoiceCandidate<T>>):List<T> = candidates
        .filter { it.english && !it.network && it.installed }
        .sortedWith(compareByDescending<SpeechVoiceCandidate<T>> { it.quality }.thenBy { it.latency }.thenBy { it.name })
        .map { it.value }
}

// Startup completion is idempotent across cancellation and late callbacks.
class StartupSpeech {
    @Volatile private var outcome:Boolean?=null
    @Synchronized fun finish(success:Boolean) { if(outcome==null)outcome=success }
    fun result():Boolean?=outcome
}

// User replies are selected before queued notifications; both queues are bounded.
class SpeechQueue<T>(private val limit:Int=32) {
    private val replies=ArrayDeque<T>()
    private val alerts=ArrayDeque<T>()
    fun offer(item:T,proactive:Boolean):Boolean {
        if(replies.size+alerts.size>=limit)return false
        (if(proactive) alerts else replies).addLast(item);return true
    }
    fun next():T? = if(replies.isNotEmpty()) replies.removeFirst() else if(alerts.isNotEmpty()) alerts.removeFirst() else null
    fun hasReplies()=replies.isNotEmpty()
    fun prependAlert(item:T):Boolean { if(replies.size+alerts.size>=limit)return false;alerts.addFirst(item);return true }
    fun clear() { replies.clear();alerts.clear() }
    fun size()=replies.size+alerts.size
}


// At most one future segment is prepared; invalidated audio is erased before use.
class SpeechLookahead {
    private val executor=Executors.newSingleThreadExecutor { task -> Thread(task,"fleet-speech-lookahead").apply { isDaemon=true } }
    private var pending:Future<ByteArray?>?=null
    private var cancelRequest:(()->Unit)?=null
    @Synchronized fun start(valid:()->Boolean,generate:()->ByteArray?,cancel:()->Unit) {
        check(pending==null)
        cancelRequest=cancel
        pending=executor.submit<ByteArray?> {
            if(!valid())return@submit null
            val audio=try { generate() } catch (_:Exception) { null }
            if(!valid()) { audio?.fill(0);null } else audio
        }
    }
    fun take(valid:()->Boolean):ByteArray? {
        val future=synchronized(this) { pending } ?: return null
        val audio=try { future.get() } catch (_:Exception) { null }
        synchronized(this) { if(pending===future) { pending=null;cancelRequest=null } }
        if(!valid()) { audio?.fill(0);return null }
        return audio
    }
    fun cancel() {
        val pair=synchronized(this) { val pair=pending to cancelRequest;pending=null;cancelRequest=null;pair }
        pair.second?.invoke()
        val future=pair.first ?: return
        if(future.isDone && !future.isCancelled)runCatching { future.get()?.fill(0) } else future.cancel(true)
    }
    fun close() { cancel();executor.shutdownNow() }
}

class SpeechRemote(private val endpoint:String, private val headers:()->Map<String,String>,
    private val open:(URL)->HttpURLConnection = { it.openConnection(Proxy.NO_PROXY) as HttpURLConnection }) {
    companion object {
        const val DEADLINE_MS=2500L
        private val timer=Executors.newSingleThreadScheduledExecutor { task -> Thread(task,"fleet-speech-deadline").apply { isDaemon=true } }
    }
    @Volatile private var current:HttpURLConnection?=null
    fun cancel() { current?.disconnect() }
    fun generate(text:String, valid:()->Boolean):ByteArray? {
        if(!valid() || text.isBlank() || text.codePointCount(0,text.length)>500)return null
        val url=URL(endpoint)
        check(url.protocol=="https" || (url.protocol=="http" && url.host=="127.0.0.1" && url.port==3219))
        val http=open(url);current=http
        val deadline=timer.schedule({http.disconnect()},DEADLINE_MS,TimeUnit.MILLISECONDS)
        try {
            http.instanceFollowRedirects=false;http.connectTimeout=1500;http.readTimeout=2500;http.useCaches=false
            http.requestMethod="POST";http.doOutput=true
            http.setRequestProperty("Content-Type","application/json")
            for((name,value) in headers())http.setRequestProperty(name,value)
            val escaped=buildString {
                for(c in text) when(c) {
                    '\"' -> append("\\\"")
                    '\\' -> append("\\\\")
                    else -> if(c.code<32) append("\\u%04x".format(c.code)) else append(c)
                }
            }
            val body=("{\"text\":\""+escaped+"\"}").toByteArray(Charsets.UTF_8)
            http.setFixedLengthStreamingMode(body.size);http.outputStream.use { it.write(body) }
            if(!valid() || http.responseCode!=200 || http.contentType?.substringBefore(';')?.trim()?.lowercase()!="audio/wav")return null
            val out=ByteArrayOutputStream();http.inputStream.use { input ->
                val buffer=ByteArray(4096)
                while(valid()) {val n=input.read(buffer);if(n<0)break;check(out.size()+n<=1_572_864);out.write(buffer,0,n)}
            }
            if(!valid())return null
            return out.toByteArray()
        } finally { deadline.cancel(false);if(current===http)current=null;http.disconnect() }
    }
}
