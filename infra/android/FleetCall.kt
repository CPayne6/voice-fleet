package com.voicefleet.app

import android.Manifest.permission.*
import android.app.*
import android.content.Intent
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import java.io.File
import java.util.concurrent.Executors
import java.text.DateFormat
import java.util.Date
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.media.session.MediaSession
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.ToneGenerator
import android.media.session.PlaybackState
import android.view.KeyEvent
import android.os.*
import android.speech.tts.TextToSpeech
import android.view.Gravity
import android.webkit.CookieManager
import android.widget.*
import io.livekit.android.LiveKit
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.track.DataPublishReliability
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

private const val embeddedOrigin = "FLEET_ORIGIN"

private fun Context.fleetOrigin() = if (embeddedOrigin.startsWith("https://")) embeddedOrigin
    else getSharedPreferences("fleet", Context.MODE_PRIVATE).getString("origin", null)

internal object OwnerSession {
    val guard = OwnerGuard()
    private val mutex = Mutex()
    @Volatile private var verifiedCookie: String? = null
    fun cookieMatches(origin: String) = verifiedCookie != null && CookieManager.getInstance().getCookie(origin + "/api/account").orEmpty() == verifiedCookie
    fun invalidate(context: Context) {
        verifiedCookie = null
        guard.update(null, null)
        context.stopService(Intent(context, FleetCall::class.java))
    }
    suspend fun verify(context: Context, origin: String): OwnerGuard.Snapshot? = mutex.withLock { withContext(Dispatchers.IO) {
        val ticket = guard.begin()
        val endpoint = URL(origin + "/api/account")
        val cookies = CookieManager.getInstance()
        val cookie = cookies.getCookie(endpoint.toString()).orEmpty()
        val marker = runCatching {
            val http = endpoint.openConnection() as HttpsURLConnection
            try {
                http.instanceFollowRedirects = false
                http.connectTimeout = 5000; http.readTimeout = 5000
                http.setRequestProperty("Cookie", cookie)
                if (http.responseCode != 200) null else {
                    val body = JSONObject(http.inputStream.bufferedReader().use { it.readText() })
                    if (body.optBoolean("authenticated")) body.optString("ownerMarker") else null
                }
            } finally { http.disconnect() }
        }.getOrNull()
        val unchanged = context.fleetOrigin() == origin && cookies.getCookie(endpoint.toString()).orEmpty() == cookie
        val result = guard.finish(ticket, if (unchanged) origin else null, if (unchanged) marker else null)
        verifiedCookie = if (result != null) cookie else null
        result
    } }
}

// Serial disk access keeps the audio thread free. No audio, commands or credentials are stored.
internal object ReplyHistory {
    private val io = Executors.newSingleThreadExecutor()
    private fun database(context: Context, action: (SQLiteDatabase) -> Unit) {
        val app = context.applicationContext
        io.execute {
            runCatching {
                SQLiteDatabase.openOrCreateDatabase(File(app.noBackupFilesDir, "replies.db"), null).use { db ->
                db.execSQL("DROP TABLE IF EXISTS replies")
                db.execSQL("CREATE TABLE IF NOT EXISTS replies_v2 (id INTEGER PRIMARY KEY, origin TEXT NOT NULL, owner TEXT NOT NULL, received INTEGER NOT NULL, body TEXT NOT NULL)")
                    action(db)
                }
            }
        }
    }
    fun purgeLegacy(context: Context) = database(context) { }
    fun add(context: Context, owner: OwnerGuard.Snapshot, text: String) = database(context) { db ->
        if (!OwnerSession.guard.valid(owner) || !OwnerSession.cookieMatches(owner.origin) || context.fleetOrigin() != owner.origin || text.isBlank()) return@database
        db.beginTransaction()
        try {
            db.execSQL("INSERT INTO replies_v2(origin,owner,received,body) VALUES(?,?,?,?)", arrayOf(owner.origin,owner.marker,System.currentTimeMillis(),text))
            db.execSQL("DELETE FROM replies_v2 WHERE id NOT IN (SELECT id FROM replies_v2 ORDER BY id DESC LIMIT 30)")
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }
    fun clear(context: Context) = database(context) { it.delete("replies_v2", null, null) }
    fun show(activity: Activity) {
        val origin = activity.fleetOrigin() ?: return
        val owner = OwnerSession.guard.snapshot() ?: return
        database(activity) { db ->
            val rows = mutableListOf<String>()
            val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
            db.rawQuery("SELECT received,body FROM replies_v2 WHERE origin=? AND owner=? ORDER BY id DESC LIMIT 30", arrayOf(origin,owner.marker)).use {
                while (it.moveToNext()) rows.add(date.format(Date(it.getLong(0))) + "\n" + it.getString(1))
            }
            activity.runOnUiThread {
                if (!activity.isFinishing && !activity.isDestroyed && activity.fleetOrigin() == origin && OwnerSession.cookieMatches(origin) && OwnerSession.guard.valid(owner)) {
                    val dialog = AlertDialog.Builder(activity).setTitle("Recent replies - saved on phone")
                        .setMessage(rows.joinToString("\n\n").ifEmpty { "No saved replies." })
                        .setPositiveButton("Close", null)
                        .setNeutralButton("Clear history") { _, _ -> clear(activity) }.show()
                    CoroutineScope(Dispatchers.Main).launch {
                        while (dialog.isShowing && !activity.isDestroyed) {
                            delay(1000)
                            if (!OwnerSession.cookieMatches(origin) && OwnerSession.verify(activity, origin) != owner) {
                                dialog.dismiss(); OwnerSession.invalidate(activity); break
                            }
                        }
                    }
                }
            }
        }
    }
}

fun installCallButton(host: Activity) {
    val button = Button(host).apply {
        text = "Headset"
        setOnClickListener { host.startActivity(Intent(host, CallPermission::class.java)) }
    }
    host.addContentView(button, FrameLayout.LayoutParams(-2, -2, Gravity.END or Gravity.CENTER_VERTICAL))
}

class CallPermission : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        box.setOnApplyWindowInsetsListener { view, insets ->
            @Suppress("DEPRECATION")
            view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            insets
        }
        val keys = CheckBox(this).apply {
            text = "Use headset media buttons during this call"
            isChecked = true
        }
        box.addView(keys)
        val bluetooth = CheckBox(this).apply {
            text = "Require Bluetooth call audio and end on headset loss"
            isChecked = true
        }
        box.addView(bluetooth)
        val cues = CheckBox(this).apply {
            text = "Short sounds for taps, starts and incoming updates"
            isChecked = true
        }
        box.addView(cues)
        box.addView(TextView(this).apply {
            text = "Speak the wake phrase and command, then tap Send here or in the notification."
        })
        box.addView(Button(this).apply {
            text = "Send"
            setOnClickListener { startService(Intent(this@CallPermission, FleetCall::class.java).setAction("send")) }
        })
        box.addView(Button(this).apply {
            text = "Start voice while screen is locked"
            setOnClickListener {
                intent.putExtra("headset", keys.isChecked)
                intent.putExtra("bluetooth", bluetooth.isChecked)
                intent.putExtra("cues", cues.isChecked)
                val permissions = mutableListOf(RECORD_AUDIO)
                if (Build.VERSION.SDK_INT >= 31) permissions.add(BLUETOOTH_CONNECT)
                if (Build.VERSION.SDK_INT >= 33) permissions.add(POST_NOTIFICATIONS)
                requestPermissions(permissions.toTypedArray(), 1)
            }
        })
        box.addView(Button(this).apply {
            text = "End voice"
            setOnClickListener { stopService(Intent(this@CallPermission, FleetCall::class.java)); finish() }
        })
        box.addView(Button(this).apply {
            text = "Recent replies"
            setOnClickListener {
                val origin = fleetOrigin() ?: return@setOnClickListener
                CoroutineScope(Dispatchers.Main).launch {
                    if (OwnerSession.verify(this@CallPermission, origin) != null) ReplyHistory.show(this@CallPermission)
                    else Toast.makeText(this@CallPermission, "Sign in to view replies.", Toast.LENGTH_LONG).show()
                }
            }
        })
        setContentView(ScrollView(this).apply { addView(box) })
    }
    override fun onRequestPermissionsResult(code: Int, names: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, names, results)
        if (code != 1) return
        if (results.isEmpty() || results.any { it != PERMISSION_GRANTED }) {
            Toast.makeText(this, "Allow audio and notification permissions to start.", Toast.LENGTH_LONG).show()
            return
        }
        val call = Intent(this, FleetCall::class.java).putExtra("headset",intent.getBooleanExtra("headset",true))
            .putExtra("bluetooth",intent.getBooleanExtra("bluetooth",true))
            .putExtra("cues",intent.getBooleanExtra("cues",true))
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(call) else startService(call)
        finish()
    }
}

class HeadsetTapRule {
    enum class Action { IGNORE, INTERRUPT, SNOOZE, SEND_AFTER_WINDOW }
    private var lastPress: Long? = null
    private var firstTap: Long? = null

    fun press(now: Long, speaking: Boolean): Action {
        if (lastPress?.let { now - it < 80L } == true) return Action.IGNORE
        lastPress = now
        if (firstTap?.let { now - it <= DOUBLE_TAP_MS } == true) {
            firstTap = null
            return Action.SNOOZE
        }
        firstTap = now
        return if (speaking) Action.INTERRUPT else Action.SEND_AFTER_WINDOW
    }

    fun reset() {
        lastPress = null
        firstTap = null
    }

    companion object {
        const val DOUBLE_TAP_MS = 380L
    }
}

// Recheck queued headset actions against the current call before dispatch.
class HeadsetCommandGate(
    private val active: () -> Boolean,
    private val ownerValid: () -> Boolean,
    private val routeValid: () -> Boolean,
    private val agentPresent: () -> Boolean
) {
    fun allows(): Boolean = active() && ownerValid() && routeValid() && agentPresent()
}

// Only an explicit user interruption resets the server's buffered turn.
class ExplicitInterruption(private val stop:()->Unit,private val reset:()->Unit) {
    fun interrupt() { stop();reset() }
}

class FleetCall : Service() {
    private var pinnedOwner: OwnerGuard.Snapshot? = null
    private val proactiveEvents = ProactiveEvents()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @Volatile private var room: Room? = null
    private var speech: TextToSpeech? = null
    private var ready = false
    private var offlineReady = false
    private var spoken: AndroidFleetSpeech? = null
    @Volatile private var startupSpeech: StartupSpeech? = null
    private var media: MediaSession? = null
    private var tones: ToneGenerator? = null
    @Volatile private var listening = false
    @Volatile private var acceptingTurns = false
    private var bluetoothOnly = true
    private fun cue(tone: Int, duration: Int): Boolean {
        if (!listening || (bluetoothOnly && !hasBluetoothRoute())) return false
        return runCatching { tones?.startTone(tone, duration) == true }.getOrDefault(false)
    }
    private class SignInRequired : SecurityException()
    private class AgentUnavailable : Exception()
    private class MediaUnavailable : Exception()
    private class HeadsetLost : SecurityException()
    private val defaultHeadsetRouting: HeadsetRouting<AudioDeviceInfo> by lazy { AndroidHeadsetRouting(this) }
    internal var headsetRoutingOverride: HeadsetRouting<AudioDeviceInfo>? = null
    private val callRoute = HeadsetCallRoute { headsetRoutingOverride ?: defaultHeadsetRouting }
    private fun hasBluetoothRoute(): Boolean = callRoute.connected()
    private val headsetTaps = HeadsetTapRule()
    private val userInterrupt = ExplicitInterruption({stopSpeech()},{sendReset()})
    private var pendingHeadsetSend: Job? = null
    private var sendSequence = 0L
    private var sendingRoom: Room? = null

    private fun cancelHeadsetSend() {
        pendingHeadsetSend?.cancel()
        pendingHeadsetSend = null
    }

    private fun stopSpeech() {
        startupSpeech?.finish(false)
        cancelHeadsetSend()
        tones?.stopTone()
        spoken?.stop()
        speech?.stop()
    }

    private fun sendReset() {
        val session=room ?: return
        val owner=pinnedOwner ?: return
        val gate=HeadsetCommandGate(
            active={room===session && listening},
            ownerValid={OwnerSession.cookieMatches(owner.origin) && OwnerSession.guard.valid(owner)},
            routeValid={ !bluetoothOnly || hasBluetoothRoute() },
            agentPresent={session.remoteParticipants.values.any { it.identity?.value=="voice-agent" }}
        )
        if(!gate.allows())return
        scope.launch {
            if(!gate.allows())return@launch
            try { session.localParticipant.publishData("reset".toByteArray(),DataPublishReliability.RELIABLE,
                identities=listOf(Participant.Identity("voice-agent"))) }
            catch (cancel:CancellationException) { throw cancel }
            catch (_:Exception) { /* An interruption is never retried automatically. */ }
        }
    }

    private fun headsetTap() {
        val session = room ?: return
        if (!listening) return
        when (headsetTaps.press(SystemClock.elapsedRealtime(), (spoken?.isSpeaking() == true || speech?.isSpeaking == true))) {
            HeadsetTapRule.Action.IGNORE -> return
            HeadsetTapRule.Action.INTERRUPT -> userInterrupt.interrupt()
            HeadsetTapRule.Action.SNOOZE -> trackCommand("snooze")
            HeadsetTapRule.Action.SEND_AFTER_WINDOW -> {
                cancelHeadsetSend()
                pendingHeadsetSend = scope.launch {
                    delay(HeadsetTapRule.DOUBLE_TAP_MS + 1L)
                    pendingHeadsetSend = null
                    if (room !== session || !listening) return@launch
                    if ((spoken?.isSpeaking() == true || speech?.isSpeaking == true)) userInterrupt.interrupt() else sendTurn()
                }
            }
        }
    }

    private fun sendTurn() {
        val session = room ?: return
        val owner = pinnedOwner ?: return
        if (!OwnerSession.cookieMatches(owner.origin) || !OwnerSession.guard.valid(owner)) { stopSpeech(); return }
        if (!listening || !acceptingTurns || sendingRoom === session || (bluetoothOnly && !hasBluetoothRoute())) return
        if (session.remoteParticipants.values.none { it.identity?.value == "voice-agent" }) return
        sendingRoom = session
        val command = "commit:" + (++sendSequence)
        stopSpeech()
        scope.launch {
            try {
                if (room !== session || !listening || (bluetoothOnly && !hasBluetoothRoute())) return@launch
                val sent = session.localParticipant.publishData(command.toByteArray(),
                    identities = listOf(Participant.Identity("voice-agent")))
                if (sent.isSuccess && room === session) cue(ToneGenerator.TONE_PROP_BEEP, 70)
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { /* A send is never retried automatically. */ }
            finally {
                if (sendingRoom === session) sendingRoom = null
            }
        }
    }

    private var lastTrackCommand = ""
    private var lastTrackAt = -1000L
    private fun trackCommand(command: String) {
        cancelHeadsetSend()
        val now = SystemClock.elapsedRealtime()
        if (command == lastTrackCommand && now - lastTrackAt < 300L) return
        lastTrackCommand = command
        lastTrackAt = now
        val session = room ?: return
        val owner = pinnedOwner ?: return
        val gate = HeadsetCommandGate(
            active = { room === session && listening && acceptingTurns },
            ownerValid = { OwnerSession.cookieMatches(owner.origin) && OwnerSession.guard.valid(owner) },
            routeValid = { !bluetoothOnly || hasBluetoothRoute() },
            agentPresent = { session.remoteParticipants.values.any { it.identity?.value == "voice-agent" } }
        )
        if (!gate.allows()) return
        scope.launch {
            if (!gate.allows()) return@launch
            try {
                session.localParticipant.publishData(command.toByteArray(),
                    identities = listOf(Participant.Identity("voice-agent")))
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { /* Headset commands are never retried automatically. */ }
        }
    }

    private fun activateHeadset() {
        media = MediaSession(this,"Voice Fleet call").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onMediaButtonEvent(event: Intent): Boolean {
                    val key = event.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT) ?: return false
                    if (key.keyCode !in listOf(KeyEvent.KEYCODE_HEADSETHOOK,
                            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY,
                            KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_NEXT,
                            KeyEvent.KEYCODE_MEDIA_PREVIOUS)) return false
                    if (key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0) {
                        when (key.keyCode) {
                            KeyEvent.KEYCODE_MEDIA_NEXT -> trackCommand("snooze")
                            KeyEvent.KEYCODE_MEDIA_PREVIOUS -> trackCommand("digest")
                            else -> headsetTap()
                        }
                    }
                    return true
                }
                override fun onPlay() = headsetTap()
                override fun onPause() = headsetTap()
                override fun onSkipToNext() = trackCommand("snooze")
                override fun onSkipToPrevious() = trackCommand("digest")
            })
            setPlaybackState(PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS)
                .setState(PlaybackState.STATE_PLAYING,PlaybackState.PLAYBACK_POSITION_UNKNOWN,1f).build())
            isActive = true
        }
    }
    override fun onBind(intent: Intent?) = null

    private fun notification(message: String): Notification {
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            val manager = requireNotNull(getSystemService(NotificationManager::class.java))
            manager.createNotificationChannel(NotificationChannel("voice", "Voice Fleet", NotificationManager.IMPORTANCE_LOW))
            Notification.Builder(this, "voice")
        } else Notification.Builder(this)
        val end = PendingIntent.getService(this, 1, Intent(this, FleetCall::class.java).setAction("end"), PendingIntent.FLAG_IMMUTABLE)
        val send = PendingIntent.getService(this, 2, Intent(this, FleetCall::class.java).setAction("send"), PendingIntent.FLAG_IMMUTABLE)
        val interrupt = PendingIntent.getService(this, 3, Intent(this, FleetCall::class.java).setAction("interrupt"), PendingIntent.FLAG_IMMUTABLE)
        return builder.setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Voice Fleet")
            .setContentText(message).setOngoing(true)
            .addAction(android.R.drawable.ic_btn_speak_now, "Send", send)
            .addAction(android.R.drawable.ic_media_pause, "Stop speech", interrupt)
            .addAction(android.R.drawable.ic_delete, "End", end).build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            "end" -> { stopSelf(); return START_NOT_STICKY }
            "send" -> { sendTurn(); if (speech == null) stopSelf(); return START_NOT_STICKY }
            "interrupt", "tap" -> { userInterrupt.interrupt(); if (speech == null) stopSelf(); return START_NOT_STICKY }
        }
        if (room != null || speech != null) return START_NOT_STICKY
        bluetoothOnly = intent?.getBooleanExtra("bluetooth",true) != false
        if (intent?.getBooleanExtra("cues",true) != false)
            tones = runCatching { ToneGenerator(AudioManager.STREAM_VOICE_CALL, 25) }.getOrNull()
        startForeground(42, notification("Connecting..."))
        scope.launch {
            try {
                val initialized = CompletableDeferred<Int>()
                speech = TextToSpeech(this@FleetCall) { status -> initialized.complete(status) }
                if (withTimeoutOrNull(8000) { initialized.await() } == TextToSpeech.SUCCESS) {
                    offlineReady = OfflineEnglishVoice.select(speech)
                }
                val origin = fleetOrigin() ?: error("No server configured")
                val attributes = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
                if (offlineReady && speech?.setAudioAttributes(attributes) != TextToSpeech.SUCCESS) offlineReady=false
                spoken=AndroidFleetSpeech(this@FleetCall,speech,{offlineReady},{hasBluetoothRoute()}) {
                    startupSpeech?.finish(false)
                    scope.launch {
                        Toast.makeText(this@FleetCall,"Speech unavailable or Bluetooth disconnected. Voice call ended.",Toast.LENGTH_LONG).show()
                        stopSelf()
                    }
                }
                ready=true
                check(origin.startsWith("https://"))
                var retries = 0
                var connectedBefore = false
                while (isActive) {
                    try {
                        val started = SystemClock.elapsedRealtime()
                        runCall(origin, intent, connectedBefore)
                        if (SystemClock.elapsedRealtime() - started >= 60000) retries = 0
                        connectedBefore = true
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (error: Exception) {
                        if (!connectedBefore || error is SecurityException || error is SignInRequired) throw error
                    }
                    if (retries >= 6) error("Reconnect limit reached")
                    startForeground(42, notification("Connection lost. Reconnecting..."))
                    delay(minOf(30000L, 1000L shl retries))
                    retries++
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: SignInRequired) {
                speech?.stop()
                Toast.makeText(this@FleetCall, "Open Voice Fleet, sign in again, then tap Headset.", Toast.LENGTH_LONG).show()
                stopSelf()
            }
            catch (_: AgentUnavailable) {
                Toast.makeText(this@FleetCall, "Voice agent unavailable. Check the server and try again.", Toast.LENGTH_LONG).show()
                stopSelf()
            }
            catch (_: MediaUnavailable) {
                Toast.makeText(this@FleetCall, "Voice connection failed. Check WARP and media routing, then retry.", Toast.LENGTH_LONG).show()
                stopSelf()
            }
            catch (_: HeadsetLost) {
                speech?.stop()
                Toast.makeText(this@FleetCall, "Bluetooth call audio unavailable. Connect your headset and start again.", Toast.LENGTH_LONG).show()
                stopSelf()
            }
            catch (_: Exception) {
                Toast.makeText(this@FleetCall, "Voice unavailable. Check sign-in and connection.", Toast.LENGTH_LONG).show()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun runCall(origin: String, intent: Intent?, reconnect: Boolean) = coroutineScope {
        val endpoint = URL(origin + "/api/voice/token")
        val cookies = CookieManager.getInstance()
        val cookie = cookies.getCookie(endpoint.toString()).orEmpty()
        fun accessCookie(value: String): List<String> = value.split(';')
            .map { it.trim() }.filter { it.substringBefore('=').trim() == "CF_Authorization" }
        val credentials = withContext(Dispatchers.IO) {
            val http = endpoint.openConnection() as HttpsURLConnection
            try {
                http.instanceFollowRedirects = false
                http.connectTimeout = 10000
                http.readTimeout = 20000
                http.requestMethod = "POST"
                http.setRequestProperty("Cookie", cookie)
                http.setRequestProperty("Origin", origin)
                http.setRequestProperty("Content-Type", "application/json")
                http.doOutput = true
                val options = JSONObject().put("tapOnly", true)
                http.outputStream.use { it.write(options.toString().toByteArray()) }
                val status = http.responseCode
                if (status in 300..399 || status == 401 || status == 403) throw SignInRequired()
                check(status in 200..299)
                val body = JSONObject(http.inputStream.bufferedReader().use { it.readText() })
                // A late response must not replace credentials after sign-out or a server switch.
                if (fleetOrigin() != origin || accessCookie(cookies.getCookie(endpoint.toString()).orEmpty()) != accessCookie(cookie))
                    throw SignInRequired()
                val rotated = http.headerFields.entries
                    .filter { it.key?.equals("Set-Cookie", ignoreCase = true) == true }
                    .flatMap { it.value.orEmpty() }
                    .filter { it.substringBefore('=').trim() == "CF_Authorization" }
                for (header in rotated) cookies.setCookie(endpoint.toString(), header)
                if (rotated.isNotEmpty()) cookies.flush()
                body
            } finally { http.disconnect() }
        }
        val owner = OwnerSession.verify(applicationContext, origin) ?: throw SignInRequired()
        if (credentials.optString("ownerMarker") != owner.marker) throw SignInRequired()
        if (pinnedOwner != null && pinnedOwner != owner) throw SignInRequired()
        pinnedOwner = owner
        spoken?.newSession()
        val session = LiveKit.create(applicationContext)
        val expiresAt = credentials.optLong("expiresAt",Long.MAX_VALUE)
        room = session
        sendSequence = 0L
        val disconnected = CompletableDeferred<Unit>()
        val agentReady = CompletableDeferred<Unit>()
        val greeting=StartupSpeech();startupSpeech=greeting
        var starting=true
        val earlyReplies=SpeechQueue<Pair<String,Boolean>>(32)
        val requireBluetooth = intent?.getBooleanExtra("bluetooth",true) != false
        val listener = launch(start = CoroutineStart.UNDISPATCHED) {
            session.events.collect { event ->
                if (event is RoomEvent.Disconnected || event is RoomEvent.Reconnecting) {
                    listening = false
                    acceptingTurns = false
                    stopSpeech()
                    cancelHeadsetSend()
                    disconnected.complete(Unit)
                }
                if (event is RoomEvent.ParticipantDisconnected && event.participant.identity?.value == "voice-agent") {
                    listening=false;acceptingTurns=false;stopSpeech();disconnected.complete(Unit)
                }
                if (event is RoomEvent.DataReceived && event.participant?.identity?.value == "voice-agent") {
                    val json = runCatching { JSONObject(String(event.data, Charsets.UTF_8)) }.getOrNull()
                    if (json?.optString("type") == "ready") agentReady.complete(Unit)
                    if (json?.optString("type") == "interrupt") stopSpeech()
                    if (json?.optString("type") == "started" && (spoken?.isSpeaking() != true && speech?.isSpeaking != true))
                        cue(ToneGenerator.TONE_PROP_BEEP2, 220)
                    if (json?.optString("type") == "response" && ready && OwnerSession.cookieMatches(origin) && OwnerSession.guard.valid(owner)) {
                        val proactive = json.optBoolean("proactive")
                        val eventId = if (!json.has("eventId")) null else json.opt("eventId") as? String ?: "invalid"
                        val text = json.optString("text").take(500)
                        if (!requireBluetooth || hasBluetoothRoute()) {
                            if (proactive && !proactiveEvents.accept(owner, eventId)) return@collect
                            if(starting) {
                                if(!earlyReplies.offer(text to proactive,proactive)) { greeting.finish(false);stopSelf() }
                                ReplyHistory.add(applicationContext,owner,text)
                                return@collect
                            }
                            if (proactive && (spoken?.isSpeaking() != true && speech?.isSpeaking != true)) cue(ToneGenerator.TONE_PROP_ACK, 160)
                            spoken?.speak(origin,text,proactive) { room===session && listening && OwnerSession.cookieMatches(origin) && OwnerSession.guard.valid(owner) }
                        }
                        ReplyHistory.add(applicationContext, owner, text)
                    }
                }
            }
        }
        try {
            val endpoint = credentials.getString("url")
            check(endpoint.startsWith("wss://"))
            try {
                if (withTimeoutOrNull(20000) { session.connect(endpoint, credentials.getString("token")); true } != true)
                    throw MediaUnavailable()
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { throw MediaUnavailable() }
            // The control service can restart independently of the LiveKit transport.
            fun agentPresent() = session.remoteParticipants.values.any { it.identity?.value == "voice-agent" }
            val joined = withTimeoutOrNull(5000) {
                while (!disconnected.isCompleted && !agentPresent()) delay(100)
                !disconnected.isCompleted
            }
            if (joined != true || !agentPresent()) throw AgentUnavailable()
            if (requireBluetooth) {
                val routed = withTimeoutOrNull(8000) {
                    while (!hasBluetoothRoute()) delay(100)
                    true
                }
                if (routed != true) throw HeadsetLost()
            }
            if (disconnected.isCompleted || !agentPresent() || System.currentTimeMillis() >= expiresAt) throw AgentUnavailable()
            if (media == null && intent?.getBooleanExtra("headset",true) == true) activateHeadset()
            listening = true
            startForeground(42, notification("Preparing speech; microphone off"))
            if (credentials.optBoolean("readyProbe")) {
                val confirmed = withTimeoutOrNull(8000) {
                    while (!agentReady.isCompleted && !disconnected.isCompleted) {
                        session.localParticipant.publishData("ready?".toByteArray())
                        withTimeoutOrNull(400) { agentReady.await() }
                    }
                    agentReady.isCompleted && !disconnected.isCompleted
                }
                if (confirmed != true || !agentPresent()) throw AgentUnavailable()
            } else throw AgentUnavailable()
            if(greeting.result()==false || disconnected.isCompleted) throw MediaUnavailable()
            spoken?.speak(origin,if (reconnect) "Voice Fleet reconnected." else "Voice Fleet connected.",onComplete={greeting.finish(true)}) { room===session && listening && OwnerSession.cookieMatches(origin) && OwnerSession.guard.valid(owner) }
            starting=false
            while(true) {
                val held=earlyReplies.next() ?: break
                spoken?.speak(origin,held.first,held.second) { room===session && listening && OwnerSession.cookieMatches(origin) && OwnerSession.guard.valid(owner) }
            }
            val began=withTimeoutOrNull(25000) {
                while(greeting.result()==null) {
                    if(disconnected.isCompleted || !OwnerSession.cookieMatches(origin) || !OwnerSession.guard.valid(owner) || !hasBluetoothRoute()) return@withTimeoutOrNull false
                    delay(100)
                }
                greeting.result()==true
            }
            if(startupSpeech===greeting)startupSpeech=null
            if(began!=true) throw MediaUnavailable()
            if (disconnected.isCompleted || !agentPresent()) throw AgentUnavailable()
            if (requireBluetooth && !hasBluetoothRoute()) throw HeadsetLost()
            if (withTimeoutOrNull(10000) { session.localParticipant.setMicrophoneEnabled(true) } != true) throw MediaUnavailable()
            if (disconnected.isCompleted || !agentPresent()) throw AgentUnavailable()
            if (requireBluetooth && !hasBluetoothRoute()) throw HeadsetLost()
            acceptingTurns=true
            startForeground(42, notification("Speak, then tap Send"))
            while (!disconnected.isCompleted && agentPresent() && System.currentTimeMillis() < expiresAt) {
                if (requireBluetooth && !hasBluetoothRoute()) throw HeadsetLost()
                if (!OwnerSession.cookieMatches(origin)) {
                    stopSpeech()
                    if (OwnerSession.verify(applicationContext, origin) != owner) throw SignInRequired()
                }
                delay(1000)
            }
        } finally {
            listening = false
            acceptingTurns = false
            if(startupSpeech===greeting)startupSpeech=null
            cancelHeadsetSend()
            headsetTaps.reset()
            tones?.stopTone()
            stopSpeech()
            listener.cancel()
            if (sendingRoom === session) sendingRoom = null
            if (room === session) {
                room = null
                session.disconnect()
                session.release()
            }
        }
    }
    override fun onDestroy() {
        listening = false
        acceptingTurns = false
        cancelHeadsetSend()
        media?.release()
        scope.cancel()
        tones?.release()
        tones = null
        room?.disconnect()
        room?.release()
        room = null
        spoken?.close()
        speech?.stop()
        speech?.shutdown()
        super.onDestroy()
    }
}
