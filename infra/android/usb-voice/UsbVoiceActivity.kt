package com.voicefleet.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

class UsbVoiceActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val routing by lazy { AndroidHeadsetRouting(this) }
    private val player by lazy { BluetoothSpeechPlayback(this) }
    private val lookahead=SpeechLookahead()
    private val speechCircuit=SpeechCircuit()
    private val active = AtomicBoolean(false)
    private val stop = AtomicBoolean(false)
    private val capturing = AtomicBoolean(false)
    @Volatile private var remoteSpeech: SpeechRemote? = null
    @Volatile private var synthesisId: String? = null
    @Volatile private var current: PcmMicSession? = null
    @Volatile private var connection: HttpURLConnection? = null
    private var secret: String? = null
    private var speech: TextToSpeech? = null
    @Volatile private var voiceReady = false
    @Volatile private var bridgeReady = false
    private var bridgeRevision = 0
    private var checking = false
    @Volatile private var foreground = false
    @Volatile private var synthesized: CompletableFuture<Boolean>? = null
    private lateinit var status: TextView
    private lateinit var button: Button
    private lateinit var replyView: TextView
    @Volatile private var generation = 0
    private fun show(value: String) { runOnUiThread { if (!isFinishing && !isDestroyed) status.text = value } }
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        cacheDir.listFiles()?.filter { it.name.startsWith("fleet-reply-") && it.name.endsWith(".wav") }?.forEach { it.delete() }
        val box=LinearLayout(this).apply { orientation=LinearLayout.VERTICAL; setPadding(32,48,32,32) }
        box.addView(TextView(this).apply { text="Fleet USB Voice Test"; textSize=24f })
        status=TextView(this).apply { text="Preparing offline speech…"; textSize=17f };box.addView(status)
        button=Button(this).apply { text="Tap to talk"; setOnClickListener { onTap() } };box.addView(button)
        replyView=TextView(this).apply { text="No reply yet.";textSize=17f };box.addView(replyView)
        setContentView(box)
        receive(intent)
        speech=TextToSpeech(this) { result ->
            if(result==TextToSpeech.SUCCESS) {
                voiceReady=OfflineEnglishVoice.select(speech) &&
                    speech?.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())==TextToSpeech.SUCCESS
            }
            showReadiness()
        }
        speech?.setOnUtteranceProgressListener(object:UtteranceProgressListener() {
            override fun onStart(id:String?) {}
            override fun onDone(id:String?) { if(id==synthesisId) synthesized?.complete(true) }
            @Deprecated("Deprecated in Android") override fun onError(id:String?) { if(id==synthesisId) synthesized?.complete(false) }
        })
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); receive(intent) }
    private fun showReadiness() {
        show(if (bridgeReady) "USB bridge ready. Connect Bluetooth, then tap to talk." else "USB session expired or unavailable. Reconnect the bridge.")
    }
    private fun receive(intent: Intent?) {
        val candidate=intent?.getStringExtra("bridge_secret")
        intent?.removeExtra("bridge_secret")
        if(candidate==null)return
        if(active.get())finishTurn("USB bridge changed. Tap to start again.")
        speechCircuit.reset()
        if(::replyView.isInitialized)replyView.text="No reply yet."
        secret=candidate.takeIf { it.matches(Regex("[A-Za-z0-9_-]{43}")) }
        bridgeReady=false
        val ticket=++bridgeRevision
        val token=secret ?: run { showReadiness();return }
        verifyReady(token,ticket) { valid -> bridgeReady=valid;showReadiness() }
    }
    private fun verifyReady(token:String,ticket:Int,done:(Boolean)->Unit) {
        checking=true;button.isEnabled=false;show("Checking local USB bridge…")
        worker.execute {
            val valid=runCatching {
                val http=URL("http://127.0.0.1:3219/ready").openConnection(Proxy.NO_PROXY) as HttpURLConnection
                try {
                    http.instanceFollowRedirects=false;http.connectTimeout=3000;http.readTimeout=3000;http.useCaches=false
                    http.setRequestProperty("Authorization","Bearer $token")
                    check(http.responseCode==200 && http.contentType?.substringBefore(';')?.trim()=="application/json")
                    val bytes=ByteArrayOutputStream()
                    http.inputStream.use { input -> val buf=ByteArray(256);while(true){val n=input.read(buf);if(n<0)break;check(bytes.size()+n<=1024);bytes.write(buf,0,n)} }
                    JSONObject(String(bytes.toByteArray(),Charsets.UTF_8)).optBoolean("ready")
                } finally { http.disconnect() }
            }.getOrDefault(false)
            main.post { if(ticket==bridgeRevision && !isDestroyed && foreground) { checking=false;button.isEnabled=true;done(valid) } }
        }
    }
    private fun onTap() {
        if(active.get()) { if(capturing.get()) { stop.set(true);show("Sending when capture stops…") } else finishTurn("Stopped.");return }
        if(checking)return
        val token=secret ?: run { show("Connect the local USB test bridge first.");return }
        val ticket=++bridgeRevision
        verifyReady(token,ticket) { valid ->
            bridgeReady=valid
            if(!valid)showReadiness() else beginCapture()
        }
    }
    private fun beginCapture() {
        val permissions=mutableListOf(Manifest.permission.RECORD_AUDIO)
        if(android.os.Build.VERSION.SDK_INT>=31) permissions.add(Manifest.permission.BLUETOOTH_CONNECT)
        val missing=permissions.filter { checkSelfPermission(it)!=PackageManager.PERMISSION_GRANTED }
        if(missing.isNotEmpty()) { requestPermissions(missing.toTypedArray(),2);show("Allow access, then tap again.");return }
        if(!active.compareAndSet(false,true))return
        stop.set(false);capturing.set(true); val ticket=++generation
        button.text="Send now"; show("Connecting Bluetooth microphone…")
        worker.execute {
            var session:PcmMicSession?=null
            var bytes:ByteArray?=null
            var replyReceived=false
            try {
                session=AndroidMicInput(this,routing).create() as PcmMicSession
                current=session
                bytes=UsbVoiceCapture.collect(session,{stop.get()},{active.get() && generation==ticket},{show("Listening on Bluetooth. Tap Send now, or wait up to 10 seconds.")})
                capturing.set(false)
                main.post { if(active.get() && generation==ticket) button.text="Stop" }
                check(bytes.isNotEmpty()) { "No audio captured." }
                check(active.get() && generation==ticket && routing.isBluetoothCallActive()) { "Bluetooth route lost." }
                show("Sending to local USB bridge…")
                val token=secret ?: throw IllegalStateException("Bridge unavailable.")
                val reply=send(bytes,token)
                replyReceived=true
                check(active.get() && generation==ticket && routing.isBluetoothCallActive()) { "Bluetooth route lost." }
                main.post { if(active.get() && generation==ticket) { replyView.text=reply;status.text="Reply received. Preparing speech…" } }
                val file=File.createTempFile("fleet-reply-", ".wav", cacheDir)
                val policy=SpeechReplyRemote(speechCircuit)
                val valid={ active.get() && generation==ticket && policy.current() && routing.isBluetoothCallActive() }
                try {
                    val source=SpeechRemote("http://127.0.0.1:3219/speech",headers={ mapOf("Authorization" to "Bearer $token") });remoteSpeech=source
                    val parts=SpeechParts.split(reply)
                    for((index,part) in parts.withIndex()) {
                        if(!valid())break
                        val audio=SpeechChoice.choose(valid,{ if(index==0)policy.fetch(valid,{voiceReady}){source.generate(part,valid)} else lookahead.take(valid) },{
                            if(!voiceReady)return@choose null
                            show("Natural voice unavailable. Using offline voice…")
                            val done=CompletableFuture<Boolean>();synthesized=done;val id="usb-reply-$ticket-$index";synthesisId=id
                            check(speech?.synthesizeToFile(part,Bundle(),file,id)==TextToSpeech.SUCCESS)
                            check(done.get(20,TimeUnit.SECONDS));if(!valid())null else file.readBytes().also { policy.offlineSelected() }
                        }) ?: throw IllegalStateException("Speech unavailable")
                        try { file.writeBytes(audio) } finally { audio.fill(0) }
                        check(valid())
                        if(index+1<parts.size && !policy.isOffline()) {
                            val canceled=AtomicBoolean(false)
                            val prefetchValid={valid() && !canceled.get()}
                            val next=SpeechRemote("http://127.0.0.1:3219/speech",headers={mapOf("Authorization" to "Bearer $token")})
                            lookahead.start(prefetchValid,{policy.fetch(prefetchValid,{voiceReady}){next.generate(parts[index+1],prefetchValid)}},{canceled.set(true);next.cancel()})
                        }
                        player.play(file,valid)
                    }
                    main.post { if(generation==ticket) finishTurn("Reply complete.") }
                } finally { lookahead.cancel();remoteSpeech=null;synthesized=null;synthesisId=null;file.delete() }
            } catch (_:Exception) {
                if(active.get() && generation==ticket) main.post { finishTurn(if(replyReceived) "Reply received, but speech or Bluetooth is unavailable." else "Turn could not be confirmed. Check the session before trying again.") }
            } finally { bytes?.fill(0); session?.close() }
        }
    }
    private fun send(bytes:ByteArray,token:String):String {
        val http=URL("http://127.0.0.1:3219/turn").openConnection(Proxy.NO_PROXY) as HttpURLConnection
        connection=http
        try {
            http.instanceFollowRedirects=false;http.connectTimeout=3000;http.readTimeout=30000
            http.requestMethod="POST";http.doOutput=true;http.useCaches=false
            http.setRequestProperty("Authorization","Bearer $token")
            http.setRequestProperty("Content-Type","application/octet-stream")
            http.setFixedLengthStreamingMode(bytes.size);http.outputStream.use { it.write(bytes) }
            check(http.responseCode==200 && http.contentType?.substringBefore(';')?.trim()=="application/json")
            val output=ByteArrayOutputStream()
            http.inputStream.use { input -> val buffer=ByteArray(1024);while(true){val count=input.read(buffer);if(count<0)break;check(output.size()+count<=4096);output.write(buffer,0,count)} }
            val text=String(output.toByteArray(),Charsets.UTF_8)
            return JSONObject(text).getString("text").trim().take(500).also { check(it.isNotEmpty()) }
        } finally { connection=null;http.disconnect() }
    }
    private fun finishTurn(message:String) {
        if(!active.getAndSet(false))return
        generation++;stop.set(true);capturing.set(false);player.cancel();lookahead.cancel();synthesisId=null;synthesized?.cancel(true);speech?.stop();remoteSpeech?.cancel();connection?.disconnect();current?.close();current=null
        button.text="Tap to talk";status.text=message
    }
    override fun onStart() { super.onStart();foreground=true }
    override fun onStop() { foreground=false;bridgeRevision++;checking=false;if(::button.isInitialized)button.isEnabled=true;finishTurn("Voice test stopped.");speech?.stop();super.onStop() }
    override fun onDestroy() { secret=null;lookahead.close();speech?.shutdown();worker.shutdownNow();super.onDestroy() }
}
