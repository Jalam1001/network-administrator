package io.github.jalam1001.netadmin

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import org.json.JSONObject
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import io.github.jalam1001.netadmin.host.ActionRunner
import io.github.jalam1001.netadmin.host.AgentServer
import io.github.jalam1001.netadmin.host.CertMaker
import io.github.jalam1001.netadmin.host.Pairing
import io.github.jalam1001.netadmin.host.SshRemote
import io.github.jalam1001.netadmin.host.Vaults
import io.github.jalam1001.netadmin.host.TokenStore
import java.io.File
import java.io.IOException
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.KeyStore
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext

/**
 * Network Administrator Server: the local server for a browser on this
 * phone. It serves the same interface as the Node agent on 127.0.0.1:47123
 * with the app's own network code, so the web app opened in Chrome scans
 * like the app does. It runs as a foreground service with a notification
 * (Android requires one for work that continues in the background); Stop on
 * the notification ends it.
 *
 * When the user allows other devices (off by default, in the app's menu), it
 * also serves https on this phone's network addresses, port 47124, with a
 * certificate made on the phone ([CertMaker]); other devices pair with the
 * 6-digit code the app and the notification show ([Pairing]). While they
 * are allowed, the service keeps the CPU and Wi-Fi awake: with the screen
 * off a phone otherwise sleeps, and the other device loses the server
 * partway through a scan.
 */
class AgentService : Service() {
    companion object {
        const val ACTION_STOP = "io.github.jalam1001.netadmin.STOP_SERVER"
        private const val CHANNEL = "server"
        private const val NOTE_ID = 47123
        private const val PREFS = "server"
        @Volatile var running = false
            private set
        @Volatile var lastError: String? = null
            private set
        /** The network server, while it runs: https://<address>:47124, the pairing code, the certificate fingerprint. */
        @Volatile var lanAddress: String? = null
            private set
        @Volatile var lanCode: String? = null
            private set
        @Volatile var lanFingerprint: String? = null
            private set
        @Volatile var lanError: String? = null
            private set
        @Volatile var pairedCount = 0
            private set
        @Volatile private var live: AgentService? = null

        fun prefs(ctx: Context): SharedPreferences = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        fun lanAllowed(ctx: Context) = prefs(ctx).getBoolean("lan", false)
        /** The user's switch "Allow remote administration (SSH) through this server": off until turned on. */
        fun sshAllowed(ctx: Context) = prefs(ctx).getBoolean("ssh", false)

        fun setSshAllowed(ctx: Context, on: Boolean) {
            prefs(ctx).edit().putBoolean("ssh", on).apply()
            if (!on) live?.serverRemote?.closeAll()
        }

        fun start(ctx: Context) {
            val i = Intent(ctx, AgentService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.startService(Intent(ctx, AgentService::class.java).setAction(ACTION_STOP))
        }

        /** The user's switch "Allow other devices on this network". Applies at once if the server runs. */
        fun setLanAllowed(ctx: Context, on: Boolean) {
            prefs(ctx).edit().putBoolean("lan", on).apply()
            if (running) start(ctx)
        }

        /** A new pairing code (devices already paired stay paired). */
        fun newCode(ctx: Context) {
            live?.pairing?.newCode()
        }

        /** Forget every paired device; each must pair again with a new code. */
        fun forgetPaired(ctx: Context) {
            val s = live
            if (s?.pairing != null) s.pairing!!.forgetAll() else prefs(ctx).edit().remove("tokens").apply()
            pairedCount = 0
            s?.refreshNote()
        }

        /** This phone's private IPv4 addresses, the Wi-Fi one first. */
        fun addresses(): List<String> {
            val out = ArrayList<Pair<Int, String>>()
            try {
                for (ni in NetworkInterface.getNetworkInterfaces() ?: return emptyList()) {
                    if (!ni.isUp || ni.isLoopback) continue
                    for (a in ni.inetAddresses) {
                        if (a !is Inet4Address || a.isLoopbackAddress || a.isLinkLocalAddress) continue
                        if (!a.isSiteLocalAddress && !a.hostAddress.orEmpty().startsWith("100.")) continue
                        // Mobile data addresses are the carrier's, never reachable by other devices: left out.
                        if (ni.name.startsWith("rmnet") || ni.name.startsWith("ccmni") || ni.name.startsWith("v4-rmnet")) continue
                        val rank = when {
                            ni.name.startsWith("wlan") -> 0
                            ni.name.startsWith("eth") -> 1
                            ni.name.startsWith("ap") || ni.name.startsWith("swlan") -> 2 // the phone's own hotspot
                            else -> 3 // VPNs such as NetBird or WireGuard
                        }
                        out.add(rank to a.hostAddress!!)
                    }
                }
            } catch (_: Exception) {}
            return out.sortedBy { it.first }.map { it.second }.distinct()
        }
    }

    private var runner: ActionRunner? = null
    private var server: AgentServer? = null
    private var lanServer: AgentServer? = null
    @Volatile private var pairing: Pairing? = null
    /** SSH for paired browsers, sharing the app's vault (passwords and keys stay on this phone). */
    internal val serverRemote by lazy { SshRemote(Vaults.get(this), "phone") }
    private var cert: X509Certificate? = null
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    private var wake: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            shutdown()
            stopSelf()
            return START_NOT_STICKY
        }
        live = this
        val r = runner ?: ActionRunner(this).also { runner = it }
        val s = server ?: AgentServer(r, BuildConfig.VERSION_NAME).also { server = it }
        try {
            s.start()
            lastError = null
            running = true
        } catch (e: IOException) {
            lastError = "Port ${AgentServer.DEFAULT_PORT} is already in use on this phone (is the local agent running in Termux?)."
            running = false
        }
        if (running) applyLan() else stopLan()
        val note = notification()
        Log.i("NetAdminServer", "start: running=$running lan=$lanAddress error=${lastError ?: lanError}")
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTE_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(NOTE_ID, note)
        if (!running) stopSelf()
        return START_NOT_STICKY
    }

    // ------------------------------------------------------------- network server

    private val tokenStore = object : TokenStore {
        override fun load(): Set<String> = prefs(this@AgentService).getStringSet("tokens", emptySet())!!.toSet()
        override fun save(hashes: Set<String>) {
            prefs(this@AgentService).edit().putStringSet("tokens", HashSet(hashes)).apply()
            pairedCount = hashes.size
        }
    }

    /** Start, stop or renew the network server to match the switch and this phone's current addresses. */
    @Synchronized
    private fun applyLan() {
        if (!lanAllowed(this)) { stopLan(); return }
        val addrs = addresses()
        if (addrs.isEmpty()) {
            stopLan()
            lanError = "This phone has no network address right now. Connect to Wi-Fi."
            return
        }
        if (lanServer?.running == true) {
            // The server listens on every address, so a new network needs no restart, and the certificate
            // stays the same: a browser that already trusts it keeps working.
            lanAddress = "https://${addrs[0]}:${AgentServer.LAN_PORT}"
            lanError = null
            return
        }
        stopLan()
        try {
            val (ssl, made) = sslFor(addrs)
            cert = made
            val p = pairing ?: Pairing(tokenStore).also { pairing = it }
            p.onCodeChanged = { code -> lanCode = code; refreshNote() }
            val ls = AgentServer(runner!!, BuildConfig.VERSION_NAME, AgentServer.LAN_PORT,
                lan = AgentServer.Lan(ssl, p, { path -> try { assets.open(path).use { it.readBytes() } } catch (_: IOException) { null } },
                    { req -> if (sshAllowed(this)) serverRemote.call(req) else JSONObject().put("ok", false).put("error", "remote_off") },
                    { req -> MonitorService.handle(this, req) }))
            ls.start()
            lanServer = ls
            lanAddress = "https://${addrs[0]}:${AgentServer.LAN_PORT}"
            lanCode = p.code
            lanFingerprint = CertMaker.fingerprint(made)
            pairedCount = p.paired
            lanError = null
            watchNetwork()
            stayAwake(true)
        } catch (e: Exception) {
            Log.w("NetAdminServer", "network server", e)
            lanError = if (e is IOException) "Port ${AgentServer.LAN_PORT} is already in use on this phone." else "The network server could not start: ${e.message}"
            stopLan()
        }
    }

    /** The certificate for these addresses: the saved one if it covers them all, otherwise a new one. */
    private fun sslFor(addrs: List<String>): Pair<SSLContext, X509Certificate> {
        val pf = prefs(this)
        val pw = (pf.getString("p12pw", null) ?: Base64.encodeToString(ByteArray(24).also { SecureRandom().nextBytes(it) }, Base64.NO_WRAP)
            .also { pf.edit().putString("p12pw", it).apply() }).toCharArray()
        val file = File(filesDir, "server-cert.p12")
        var ks: KeyStore? = null
        val known = HashSet<String>()
        if (file.exists()) {
            try {
                val k = KeyStore.getInstance("PKCS12").apply { file.inputStream().use { load(it, pw) } }
                val c = k.getCertificate("server") as X509Certificate
                c.checkValidity()
                // Kept for as long as it is valid, whatever the addresses: each browser trusts this one certificate.
                ks = k
            } catch (_: Exception) {}
        }
        if (ks == null) {
            val all = (known + addrs + "127.0.0.1").toList().takeLast(16)
            val made = CertMaker.make(all).keyStore(pw)
            file.outputStream().use { made.store(it, pw) }
            ks = made
            Log.i("NetAdminServer", "made a new certificate for $all")
        }
        val store: KeyStore = ks ?: error("no key store")
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, pw) }
        val ssl = SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
        return ssl to (store.getCertificate("server") as X509Certificate)
    }

    /** CPU and Wi-Fi stay awake while other devices may connect (released when the switch or the server goes off). */
    private fun stayAwake(on: Boolean) {
        if (on) {
            if (wake == null) wake = getSystemService(PowerManager::class.java)
                ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "netadmin:lan-server")?.apply { setReferenceCounted(false); acquire() }
            if (wifiLock == null) {
                val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else @Suppress("DEPRECATION") WifiManager.WIFI_MODE_FULL_HIGH_PERF
                wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager)
                    ?.createWifiLock(mode, "netadmin:lan-server")?.apply { setReferenceCounted(false); acquire() }
            }
        } else {
            try { wake?.release() } catch (_: Exception) {}
            try { wifiLock?.release() } catch (_: Exception) {}
            wake = null
            wifiLock = null
        }
    }

    private fun stopLan() {
        stayAwake(false)
        lanServer?.stop()
        lanServer = null
        lanAddress = null
        lanCode = null
        if (!lanAllowed(this)) lanError = null
        unwatchNetwork()
    }

    private fun watchNetwork() {
        if (netCallback != null) return
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) { renew() }
            override fun onLost(network: Network) { renew() }
        }
        try { cm.registerDefaultNetworkCallback(cb); netCallback = cb } catch (_: Exception) {}
    }

    private fun renew() {
        if (!running) return
        val before = lanAddress
        applyLan()
        if (lanAddress != before) refreshNote()
    }

    private fun unwatchNetwork() {
        val cb = netCallback ?: return
        try { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } catch (_: Exception) {}
        netCallback = null
    }

    // ------------------------------------------------------------- notification

    private fun text(withCode: Boolean): String = when {
        !running -> lastError ?: "Stopped."
        // What another device needs comes first, so it shows even when the notification is folded.
        lanAddress != null -> (if (withCode) "Address $lanAddress · pairing code $lanCode. " else "Address $lanAddress. ") +
            "On another device, open the web app and enter them. The phone stays awake while other devices are allowed."
        lanError != null -> "Running on this phone. ${lanError}"
        else -> "Running on this phone. Open the web app in your browser; it connects by itself."
    }

    fun refreshNote() {
        try { getSystemService(NotificationManager::class.java).notify(NOTE_ID, notification()) } catch (_: Exception) {}
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Network Administrator Server", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown while the server for the web app is running"
            })
        }
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val stop = PendingIntent.getService(this, 1, Intent(this, AgentService::class.java).setAction(ACTION_STOP), flags)
        val open = PendingIntent.getActivity(this, 2, Intent(this, MainActivity::class.java), flags)
        fun builder() = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
        val full = text(true)
        // On the lock screen the pairing code is left out.
        val lockScreen = builder().setSmallIcon(R.drawable.ic_server).setContentTitle("Network Administrator Server").setContentText(text(false)).build()
        return builder().setSmallIcon(R.drawable.ic_server)
            .setContentTitle("Network Administrator Server")
            .setContentText(full)
            .setStyle(Notification.BigTextStyle().bigText(full))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(lockScreen)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }

    private fun shutdown() {
        try { serverRemote.closeAll() } catch (_: Exception) {}
        stopLan()
        server?.stop()
        server = null
        runner?.close()
        runner = null
        running = false
        live = null
        Log.i("NetAdminServer", "stopped")
    }

    override fun onDestroy() {
        shutdown()
        super.onDestroy()
    }
}
