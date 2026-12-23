package com.voicefleet.app.usb

import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.InputFilter
import android.text.InputType
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors

private const val FIXTURE = "http://127.0.0.1:3215"
private const val MAX_TRANSCRIPT_LENGTH = 2_000
private const val MAX_RESPONSE_LENGTH = 32_768
private const val CLOUD_STATUS = "check session atlas on cloud"
private const val LAB_STATUS = "check session atlas on lab"
private const val UNSUPPORTED = "That command is not supported here."
private const val DRAFT_KEY = "transcriptDraft"
private const val REPLY_KEY = "transcriptReply"
private val page = Color.rgb(245, 248, 245)
private val ink = Color.rgb(21, 38, 31)
private val muted = Color.rgb(75, 95, 84)
private val accent = Color.rgb(19, 85, 62)
private val border = Color.rgb(166, 187, 174)
private val tint = Color.rgb(228, 239, 232)

class UsbActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var transcript: EditText
    private lateinit var status: TextView
    private lateinit var reply: TextView
    private lateinit var send: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            isFocusableInTouchMode = true
            setPadding(dp(24), dp(28), dp(24), dp(28))
        }
        val scroll = ScrollView(this).apply {
            setBackgroundColor(page)
            setOnApplyWindowInsetsListener { view, insets ->
                @Suppress("DEPRECATION")
                view.setPadding(
                    insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                    insets.systemWindowInsetRight, insets.systemWindowInsetBottom,
                )
                insets
            }
            addView(container)
        }
        container.addView(TextView(this).apply {
            text = "Voice Fleet USB"
            textSize = 30f
            setTextColor(ink)
            setTypeface(typeface, Typeface.BOLD)
        })
        status = TextView(this).apply {
            text = "Checking USB simulation…"
            textSize = 15f
            setTextColor(muted)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        container.addView(status, spaced(6))
        val label = heading("Transcript").apply { labelFor = View.generateViewId() }
        container.addView(label, spaced(28))
        transcript = EditText(this).apply {
            id = label.labelFor
            hint = "Type a transcript"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            filters = arrayOf(InputFilter.LengthFilter(MAX_TRANSCRIPT_LENGTH))
            minLines = 2
            textSize = 17f
            setTextColor(ink)
            setHintTextColor(muted)
            background = rounded(Color.WHITE, border)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            setText(savedInstanceState?.getString(DRAFT_KEY) ?: CLOUD_STATUS)
        }
        container.addView(transcript, spaced(8))

        val examples = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            addView(example("Cloud status", CLOUD_STATUS))
            addView(example("Lab status", LAB_STATUS))
        }
        container.addView(examples, spaced(8))
        send = actionButton("Send", accent, Color.WHITE).apply {
            setOnClickListener { sendTranscript() }
        }
        container.addView(send, spaced(12))
        container.addView(heading("Simulation reply"), spaced(26))
        reply = TextView(this).apply {
            text = savedInstanceState?.getString(REPLY_KEY) ?: "The reply will appear here."
            textSize = 17f
            setTextColor(ink)
            background = rounded(tint)
            setPadding(dp(16), dp(16), dp(16), dp(16))
            setTextIsSelectable(true)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        container.addView(reply, spaced(8))
        setContentView(scroll)
        container.requestFocus()
        runRequest(null)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString(DRAFT_KEY, transcript.text.toString())
        outState.putString(REPLY_KEY, reply.text.toString())
        super.onSaveInstanceState(outState)
    }

    private fun example(label: String, phrase: String) = actionButton(label, tint, accent).apply {
        layoutParams = LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, 1f).apply {
            marginEnd = dp(6)
        }
        setOnClickListener {
            transcript.setText(phrase)
            transcript.setSelection(phrase.length)
            transcript.error = null
        }
    }

    private fun heading(value: String) = TextView(this).apply {
        text = value
        textSize = 16f
        setTextColor(ink)
        setTypeface(typeface, Typeface.BOLD)
    }

    private fun actionButton(label: String, fill: Int, foreground: Int) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 16f
        setTextColor(foreground)
        minimumHeight = dp(48)
        setPadding(dp(12), dp(8), dp(12), dp(8))
        background = RippleDrawable(ColorStateList.valueOf(0x22000000), rounded(fill), null)
    }

    private fun rounded(fill: Int, outline: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(12).toFloat()
        outline?.let { setStroke(dp(1), it) }
    }

    private fun spaced(top: Int) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
        topMargin = dp(top)
    }

    private fun sendTranscript() {
        val text = transcript.text.toString().trim()
        if (text.isEmpty()) {
            transcript.error = "Enter a transcript."
            return
        }
        runRequest(text)
    }

    private fun runRequest(text: String?) {
        send.isEnabled = false
        send.alpha = 0.65f
        status.text = if (text == null) "Checking USB simulation…" else "Sending…"
        executor.execute {
            val result = runCatching {
                val health = request("/health")
                check(health.opt("simulation") == true)
                val info = request("/api/local-fixture/info")
                check(info.optString("mode") == "simulation")
                check(info.optString("protocol") == "fleet-usb-fixture-v1")
                text?.let {
                    request("/api/local-fixture/transcript", JSONObject().put("text", it))
                        .getString("reply")
                }
            }
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                send.isEnabled = true
                send.alpha = 1f
                if (result.isSuccess) {
                    status.text = "USB simulation connected"
                    result.getOrNull()?.let {
                        reply.text = if (it == UNSUPPORTED) {
                            "$UNSUPPORTED Try “$CLOUD_STATUS” or tap a status example above."
                        } else {
                            it
                        }
                    }
                } else {
                    status.text = if (text == null) "USB simulation unavailable" else "Send could not be confirmed"
                    reply.text = "Check the USB connection and local Fleet simulation."
                }
            }
        }
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}

private fun request(path: String, payload: JSONObject? = null): JSONObject {
    val connection = URL(FIXTURE + path).openConnection(Proxy.NO_PROXY) as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 2_000
        connection.readTimeout = 5_000
        connection.useCaches = false
        connection.setRequestProperty("Accept", "application/json")
        if (payload != null) {
            val bytes = payload.toString().toByteArray(Charsets.UTF_8)
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.outputStream.use { it.write(bytes) }
        }
        check(connection.responseCode == 200)
        check(connection.contentType?.substringBefore(';')?.trim() == "application/json")
        val response = ByteArrayOutputStream()
        connection.inputStream.use { input ->
            val buffer = ByteArray(2048)
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                check(response.size() + count <= MAX_RESPONSE_LENGTH)
                response.write(buffer, 0, count)
            }
        }
        return JSONObject(String(response.toByteArray(), Charsets.UTF_8))
    } finally {
        connection.disconnect()
    }
}
