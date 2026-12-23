package com.voicefleet.app.usb

import android.app.Activity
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
            setPadding(dp(20), dp(20), dp(20), dp(20))
        }
        val scroll = ScrollView(this).apply {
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
            textSize = 25f
        })
        status = TextView(this).apply {
            text = "Checking USB simulation…"
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        container.addView(status)
        transcript = EditText(this).apply {
            hint = "E.g. check session atlas on cloud"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            filters = arrayOf(InputFilter.LengthFilter(MAX_TRANSCRIPT_LENGTH))
            minLines = 3
        }
        container.addView(transcript, MATCH_PARENT, WRAP_CONTENT)
        send = Button(this).apply {
            text = "Send"
            setOnClickListener { sendTranscript() }
        }
        container.addView(send, MATCH_PARENT, WRAP_CONTENT)
        reply = TextView(this).apply {
            setTextIsSelectable(true)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        container.addView(reply, MATCH_PARENT, WRAP_CONTENT)
        setContentView(scroll)
        runRequest(null)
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
                if (result.isSuccess) {
                    status.text = "USB simulation connected"
                    result.getOrNull()?.let { reply.text = it }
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
