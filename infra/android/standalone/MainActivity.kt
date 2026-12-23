package com.voicefleet.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import java.net.URI
import java.util.Locale

class MainActivity : Activity() {
    private lateinit var browser: WebView
    private lateinit var address: TextView
    private lateinit var headsetCheck: HeadsetCheck
    private lateinit var micCheck: MicCheck
    private lateinit var micStatus: TextView
    private val preferences by lazy { getSharedPreferences("fleet", MODE_PRIVATE) }
    private var pendingLink: String? = null
    private var waitingForGithub = false
    private var foreground = false
    private fun hostedOrigin(): String? {
        val id = resources.getIdentifier("fleet_hosted_origin", "string", packageName)
        return if (id == 0) null else origin(getString(id))
    }
    private fun externalAuthorization(uri: android.net.Uri): Boolean {
        if (uri.scheme != "https" || uri.host != "github.com" || uri.port != -1 || uri.userInfo != null || uri.path != "/login/oauth/authorize") return false
        try { waitingForGithub = true; startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
        catch (_: Exception) { waitingForGithub = false; android.widget.Toast.makeText(this, "Open GitHub in your browser to continue.", android.widget.Toast.LENGTH_LONG).show() }
        return true
    }
    override fun onResume() {
        super.onResume()
        foreground = true
        if (waitingForGithub && ::browser.isInitialized) {
            waitingForGithub = false
            preferences.getString("origin", null)?.let(::origin)?.let { browser.loadUrl("$it/login.html") }
        }
    }
    private fun deviceLink(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val uri = intent.data ?: return null
        val hosted = hostedOrigin() ?: return null
        if (uri.scheme != "https" || uri.userInfo != null || origin("https://${uri.authority}") != hosted || uri.path != "/device" || uri.fragment != null || uri.queryParameterNames != setOf("code")) return null
        val codes = uri.getQueryParameters("code")
        val code = codes.singleOrNull() ?: return null
        if (!code.matches(Regex("[A-Za-z0-9-]{1,128}"))) return null
        return "$hosted/device?code=$code"
    }

    private fun origin(input: String): String? = try {
        val uri = URI(input.trim())
        val host = uri.host?.lowercase(Locale.ROOT)
        if (!uri.scheme.equals("https", true) || host.isNullOrBlank() || uri.userInfo != null ||
            uri.rawQuery != null || uri.rawFragment != null || (uri.rawPath != "" && uri.rawPath != "/") ||
            uri.port !in -1..65535 || uri.port == 0) null
        else "https://" + host + (if (uri.port == -1 || uri.port == 443) "" else ":${uri.port}")
    } catch (_: Exception) { null }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        ReplyHistory.purgeLegacy(this)
        window.statusBarColor = Color.rgb(16, 18, 21)
        window.navigationBarColor = Color.rgb(16, 18, 21)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(Color.rgb(16, 18, 21)) }
        val bar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(12, 6, 12, 6) }
        address = TextView(this).apply { setTextColor(Color.rgb(118, 222, 208)); textSize = 13f; setPadding(4, 12, 4, 12) }
        bar.addView(address, LinearLayout.LayoutParams(0, -2, 1f))
        bar.addView(Button(this).apply { text = "Server"; setOnClickListener { editServer() } })
        bar.addView(Button(this).apply {
            text = "Headset"
            setOnClickListener {
                if (preferences.contains("origin")) startActivity(android.content.Intent(this@MainActivity,CallPermission::class.java))
                else editServer()
            }
        })
        root.addView(bar)
        val checkRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(12, 0, 12, 4) }
        val checkStatus = TextView(this).apply { setTextColor(Color.LTGRAY); textSize = 13f; text = "Offline Bluetooth audio check"; setPadding(8, 12, 4, 4) }
        headsetCheck = HeadsetCheck(this) { checkStatus.text = it }
        checkRow.addView(Button(this).apply { text = "Check headset"; setOnClickListener { requestHeadsetCheck() } })
        checkRow.addView(checkStatus, LinearLayout.LayoutParams(0, -2, 1f))
        root.addView(checkRow)
        val micRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(12, 0, 12, 4) }
        micStatus = TextView(this).apply { setTextColor(Color.LTGRAY); textSize = 13f; text = "Offline Bluetooth microphone check"; setPadding(8, 12, 4, 4) }
        micCheck = MicCheck(AndroidMicInput(this)) { text -> runOnUiThread { if (foreground && !isFinishing && !isDestroyed) micStatus.text = text } }
        micRow.addView(Button(this).apply { text = "Check microphone"; setOnClickListener { requestMicCheck() } })
        micRow.addView(micStatus, LinearLayout.LayoutParams(0, -2, 1f))
        root.addView(micRow)
        browser = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
                override fun onShowFileChooser(view: WebView?, callback: android.webkit.ValueCallback<Array<android.net.Uri>>?, params: FileChooserParams?): Boolean { callback?.onReceiveValue(null); return true }
            }
            webViewClient = object : WebViewClient() {
                override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                    val uri = android.net.Uri.parse(url)
                    if (uri.path?.startsWith("/cdn-cgi/access/") == true || (uri.scheme == "https" && origin("https://${uri.authority}") != preferences.getString("origin", null)))
                        OwnerSession.invalidate(this@MainActivity)
                    address.text = if (uri.scheme == "https") uri.authority else ""
                }
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = externalAuthorization(request.url) || !request.url.scheme.equals("https", true)
                @Suppress("DEPRECATION")
                override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean = externalAuthorization(android.net.Uri.parse(url)) || !android.net.Uri.parse(url).scheme.equals("https", true)
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val scheme = request.url.scheme
                    return if (scheme.equals("http", true) || scheme.equals("file", true) || scheme.equals("content", true)) WebResourceResponse("text/plain", "UTF-8", null) else null
                }
            }
        }
        root.addView(browser, LinearLayout.LayoutParams(-1, 0, 1f))
        if (android.os.Build.VERSION.SDK_INT >= 23) root.setOnApplyWindowInsetsListener { view, insets ->
            @Suppress("DEPRECATION")
            view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            insets
        }
        setContentView(root)
        pendingLink = deviceLink(intent)
        val saved = preferences.getString("origin", null)?.let(::origin)
        if (saved == null) chooseServer() else loadServer(saved)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pendingLink = deviceLink(intent)
        val saved = preferences.getString("origin", null)?.let(::origin)
        if (saved != null && saved == hostedOrigin() && pendingLink != null) loadServer(saved)
    }
    private fun loadServer(value: String) {
        address.text = value
        val link = pendingLink.takeIf { value == hostedOrigin() }
        pendingLink = null
        browser.loadUrl(link ?: value)
    }
    private fun chooseServer() {
        val hosted = hostedOrigin()
        if (hosted == null) { editServer(); return }
        AlertDialog.Builder(this).setTitle("Connect to Fleet")
            .setMessage("Continue to $hosted, or enter a self-hosted server address.")
            .setPositiveButton("Continue") { _, _ -> preferences.edit().putString("origin", hosted).apply(); loadServer(hosted) }
            .setNegativeButton("Self-hosted") { _, _ -> editServer() }
            .setNeutralButton("Check headset") { _, _ -> requestHeadsetCheck() }.show()
    }
    private fun editServer() {
        val input = EditText(this).apply { hint = "https://fleet.example.com"; setSingleLine(); setText(preferences.getString("origin", "")) }
        val dialog = AlertDialog.Builder(this).setTitle("Fleet server origin").setMessage("Enter a trusted HTTPS server address.").setView(input).setNegativeButton("Cancel", null).setNeutralButton("Check headset") { _, _ -> requestHeadsetCheck() }.setPositiveButton("Save", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val value = origin(input.text.toString())
                if (value == null) { input.error = "Enter an HTTPS origin without a path or credentials"; return@setOnClickListener }
                val old = preferences.getString("origin", null)
                if (old != value) {
                    OwnerSession.invalidate(this)
                    preferences.edit().remove("origin").apply()
                    ReplyHistory.clear(this)
                    stopService(Intent(this, FleetCall::class.java))
                    browser.stopLoading(); browser.loadUrl("about:blank"); browser.clearHistory(); browser.clearCache(true); browser.clearFormData()
                    android.webkit.WebStorage.getInstance().deleteAllData()
                    CookieManager.getInstance().removeAllCookies { CookieManager.getInstance().flush(); preferences.edit().putString("origin", value).apply(); loadServer(value) }
                } else loadServer(value)
                dialog.dismiss()
            }
        }
        dialog.show()
    }
    private fun requestHeadsetCheck() {
        if (android.os.Build.VERSION.SDK_INT >= 31 && checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(android.Manifest.permission.BLUETOOTH_CONNECT), 27)
        else headsetCheck.start()
    }
    private fun requestMicCheck() {
        val needed = mutableListOf<String>()
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) needed.add(android.Manifest.permission.RECORD_AUDIO)
        if (android.os.Build.VERSION.SDK_INT >= 31 && checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) != android.content.pm.PackageManager.PERMISSION_GRANTED) needed.add(android.Manifest.permission.BLUETOOTH_CONNECT)
        if (needed.isEmpty()) micCheck.start() else requestPermissions(needed.toTypedArray(), 28)
    }
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == 27) {
            if (results.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) headsetCheck.start()
            else android.widget.Toast.makeText(this, "Nearby device access is needed to check Bluetooth audio.", android.widget.Toast.LENGTH_LONG).show()
        }
        if (requestCode == 28) {
            if (results.isNotEmpty() && results.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED } && foreground) micCheck.start()
            else if (results.isNotEmpty() && results.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }) android.widget.Toast.makeText(this, "Tap Check microphone to start.", android.widget.Toast.LENGTH_LONG).show()
            else android.widget.Toast.makeText(this, "Microphone and nearby device access are needed for this check.", android.widget.Toast.LENGTH_LONG).show()
        }
    }
    override fun onPause() { foreground = false; if (::micCheck.isInitialized) { micCheck.cancel(); micStatus.text = "Microphone check stopped. Tap to retry." }; super.onPause() }
    @Suppress("DEPRECATION")
    override fun onBackPressed() { if (browser.canGoBack()) browser.goBack() else super.onBackPressed() }
    override fun onDestroy() { micCheck.cancel(); headsetCheck.close(); browser.destroy(); super.onDestroy() }
}
