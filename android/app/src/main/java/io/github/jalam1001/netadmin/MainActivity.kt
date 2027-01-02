package io.github.jalam1001.netadmin

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.github.jalam1001.netadmin.host.HostBridge
import java.io.ByteArrayInputStream

/**
 * The Android host. It shows the shared web app (the same files as GitHub
 * Pages, bundled as APK assets) in a WebView and gives it the operating
 * system calls a browser lacks, through [HostBridge]. Every decision about
 * what to scan, and all of Network Topology, runs in the shared WASM core.
 *
 * Assets are served from the reserved origin https://appassets.androidplatform.net/
 * so ES modules and WebAssembly work as on the web. Nothing else is loaded:
 * any other request is refused, and links to other sites open in the browser.
 */
class MainActivity : Activity() {
    internal lateinit var webView: WebView
    private lateinit var bridge: HostBridge
    private val main = Handler(Looper.getMainLooper())
    private var filePick: ValueCallback<Array<Uri>>? = null
    private var netCallback: ConnectivityManager.NetworkCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        webView = WebView(this)
        val root = FrameLayout(this)
        root.setBackgroundColor(if (isNight()) 0xFF0B1220.toInt() else 0xFFFFFFFF.toInt())
        root.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        // Android 15 draws apps edge to edge; keep the page clear of the system bars.
        root.setOnApplyWindowInsetsListener { v, insets ->
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(b.left, b.top, b.right, b.bottom)
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }

        val s = webView.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        s.userAgentString = s.userAgentString + " NetworkAdministratorAndroid/" + BuildConfig.VERSION_NAME

        val loader = WebViewAssetLoader.Builder()
            .setDomain(ASSET_HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val url = request.url
                if (url.host == ASSET_HOST) {
                    val path = if (url.path.isNullOrEmpty() || url.path == "/") url.buildUpon().path("/index.html").build() else url
                    loader.shouldInterceptRequest(path)?.let { return it }
                }
                return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == ASSET_HOST) return false
                if (request.url.scheme == "https") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    } catch (_: ActivityNotFoundException) {
                        // no browser installed
                    }
                }
                return true
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                filePick?.onReceiveValue(null)
                filePick = callback
                val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain", "application/octet-stream"))
                return try {
                    startActivityForResult(i, REQ_OPEN)
                    true
                } catch (_: ActivityNotFoundException) {
                    filePick = null
                    false
                }
            }
        }

        bridge = HostBridge(this, main)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "NetAdminHost", setOf("https://$ASSET_HOST"), bridge)
        }
        watchNetworks()
        if (savedInstanceState != null) webView.restoreState(savedInstanceState)
        else webView.loadUrl(START_URL + routeOf(intent))
    }

    /** A notification of Service Monitoring opens its screen (v0.9.0). */
    private fun routeOf(i: Intent?): String = if (i?.getStringExtra("route") == "#/m/services") "#/m/services" else ""

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (routeOf(intent).isNotEmpty()) webView.evaluateJavascript("location.hash = '#/m/services'", null)
    }

    /** Service Monitoring's Start: on Android 13+ ask once to show notifications, then start either way. */
    fun startMonitoring(done: () -> Unit) {
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            afterPermission = { MonitorService.start(this); done() }
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
        } else {
            MonitorService.start(this)
            done()
        }
    }
    private var afterPermission: (() -> Unit)? = null

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode == REQ_NOTIFY) { afterPermission?.invoke(); afterPermission = null; return }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    fun notificationsAllowed(): Boolean = android.os.Build.VERSION.SDK_INT < 33 ||
        checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED

    private fun isNight() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
        android.content.res.Configuration.UI_MODE_NIGHT_YES

    /** Tell the page when a network appears, goes away or changes, so the screens stay current. */
    private fun watchNetworks() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val notify = Runnable { bridge.event("networksChanged") }
        val cb = object : ConnectivityManager.NetworkCallback() {
            fun later() {
                main.removeCallbacks(notify)
                main.postDelayed(notify, 400)
            }
            override fun onAvailable(network: Network) = later()
            override fun onLost(network: Network) = later()
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = later()
            override fun onLinkPropertiesChanged(network: Network, lp: android.net.LinkProperties) = later()
        }
        try {
            val req = NetworkRequest.Builder().removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build()
            cm.registerNetworkCallback(req, cb)
            netCallback = cb
        } catch (_: RuntimeException) {
            // too many callbacks system-wide; the page can still refresh by hand
        }
    }

    fun saveDocument(name: String, mime: String, requestCode: Int) {
        val i = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime)
            .putExtra(Intent.EXTRA_TITLE, name)
        startActivityForResult(i, requestCode)
    }

    @Deprecated("Plain Activity result API; no AndroidX activity dependency")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_OPEN) {
            val uri = if (resultCode == RESULT_OK) data?.data else null
            filePick?.onReceiveValue(uri?.let { arrayOf(it) })
            filePick = null
            return
        }
        if (requestCode >= REQ_SAVE_BASE) {
            bridge.onSaved(requestCode, if (resultCode == RESULT_OK) data?.data else null)
            return
        }
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    @Deprecated("Back handling for API 26-32; the page keeps its own history")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else {
            @Suppress("DEPRECATION")
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        netCallback?.let { cb -> try { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } catch (_: RuntimeException) {} }
        bridge.close()
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        const val ASSET_HOST = "appassets.androidplatform.net"
        const val START_URL = "https://$ASSET_HOST/index.html"
        const val REQ_OPEN = 7
        const val REQ_NOTIFY = 8
        const val REQ_SAVE_BASE = 100
    }
}
