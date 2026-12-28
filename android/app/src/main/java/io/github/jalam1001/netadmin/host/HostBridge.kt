package io.github.jalam1001.netadmin.host

import android.content.Context
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Handler
import android.util.Base64
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import io.github.jalam1001.netadmin.BuildConfig
import io.github.jalam1001.netadmin.MainActivity
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Message channel between the shared web app and Android. The page posts
 * JSON requests to window.NetAdminHost; answers come back on the same
 * channel with the request number. Only the bundled page's origin can use
 * it (addWebMessageListener's origin rule). Every network action is checked
 * by [Rules] before anything is sent.
 *
 * Requests: hostInfo, run {actions}, cancel {ids}, saveFile {name, mime, text},
 * legacy (v0.3.0 saved result), appInfo.
 */
class HostBridge(private val activity: MainActivity, private val main: Handler) : WebViewCompat.WebMessageListener {
    private val ctx: Context = activity.applicationContext
    private val networks = NetworkReader(ctx)
    private val probes: ExecutorService = Executors.newFixedThreadPool(64) { r -> Thread(r, "netadmin-probe").apply { isDaemon = true } }
    private val io: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "netadmin-io").apply { isDaemon = true } }
    @Volatile private var proxy: JavaScriptReplyProxy? = null
    private val saves = HashMap<Int, Pair<Int, String>>()
    private val saveSeq = AtomicInteger(MainActivity.REQ_SAVE_BASE)
    private val cancelled = java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<Int, Boolean>())

    override fun onPostMessage(view: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, reply: JavaScriptReplyProxy) {
        if (!isMainFrame) return
        proxy = reply
        val req = try {
            JSONObject(message.data ?: return)
        } catch (_: Exception) {
            return
        }
        val n = req.optInt("n")
        when (req.optString("op")) {
            "hostInfo" -> io.execute { send(JSONObject().put("n", n).put("info", networks.hostInfo())) }
            "appInfo" -> send(JSONObject().put("n", n).put("version", BuildConfig.VERSION_NAME).put("platform", networks.platform()))
            "run" -> run(n, req.optJSONArray("actions") ?: JSONArray())
            "cancel" -> {
                val ids = req.optJSONArray("ids") ?: JSONArray()
                for (i in 0 until ids.length()) {
                    cancelled += ids.optInt(i)
                    Probes.cancel(ids.optInt(i))
                }
            }
            "saveFile" -> main.post { save(n, req.optString("name", "export.txt"), req.optString("mime", "text/plain"), req.optString("text")) }
            "legacy" -> io.execute { send(JSONObject().put("n", n).put("saved", LegacyStore.read(ctx) ?: JSONObject.NULL)) }
        }
    }

    fun event(name: String) = send(JSONObject().put("event", name))

    private fun send(o: JSONObject) {
        val text = o.toString()
        main.post { try { proxy?.postMessage(text) } catch (_: IllegalStateException) {} }
    }

    private fun fail(n: Int, id: Int, why: String) = send(JSONObject().put("n", n).put("result", JSONObject().put("id", id).put("ok", false).put("error", "refused: $why")))

    private fun run(n: Int, actions: JSONArray) {
        val dns by lazy { networks.dnsServers() }
        for (i in 0 until actions.length()) {
            val a = actions.optJSONObject(i) ?: continue
            val id = a.optInt("id")
            when (a.optString("kind")) {
                "reach" -> {
                    val ip = a.optString("ip")
                    val st = a.optJSONArray("steps") ?: JSONArray()
                    val steps = (0 until st.length()).mapNotNull { j ->
                        st.optJSONObject(j)?.let { s -> Probes.Step(s.optBoolean("icmp"), s.optInt("tcp"), s.optInt("timeoutMs")) }
                    }
                    val why = Rules.checkReach(ip, steps)
                    if (why != null) {
                        fail(n, id, why)
                        continue
                    }
                    probes.execute {
                        if (id in cancelled) return@execute
                        val r = Probes.reach(ip, steps)
                        val o = JSONObject().put("id", id).put("ok", r.ok)
                        if (r.ok) o.put("step", r.step).put("rttMs", r.rttMs).put("detail", r.detail)
                        send(JSONObject().put("n", n).put("result", o))
                    }
                }
                "udp" -> {
                    val sa = a.optJSONArray("sends") ?: JSONArray()
                    val sends = (0 until sa.length()).mapNotNull { j ->
                        sa.optJSONObject(j)?.let { s ->
                            val data = try { Base64.decode(s.optString("data"), Base64.DEFAULT) } catch (_: IllegalArgumentException) { ByteArray(Rules.MAX_PAYLOAD + 1) }
                            Probes.Send(s.optString("ip"), s.optInt("port"), data)
                        }
                    }
                    val listen = a.optInt("listenMs")
                    val multicast = a.optBoolean("multicast")
                    io.execute {
                        val why = Rules.checkUdp(sends, listen, dns)
                        if (why != null) return@execute fail(n, id, why)
                        val lock = if (multicast) multicastLock() else null
                        val r = try { Probes.udp(id, sends, listen) } finally { lock?.release() }
                        val packets = JSONArray()
                        for (p in r.packets) packets.put(JSONObject().put("ip", p.ip).put("port", p.port).put("data", Base64.encodeToString(p.data, Base64.NO_WRAP)))
                        send(JSONObject().put("n", n).put("result", JSONObject().put("id", id).put("ok", r.ok).put("sent", r.sent)
                            .put("error", r.error ?: JSONObject.NULL).put("packets", packets)))
                    }
                }
                "neighbors" -> io.execute {
                    val sources = JSONArray()
                    for (s in Probes.neighbors()) sources.put(JSONObject().put("name", s.name).put("ok", s.ok).put("text", s.text ?: JSONObject.NULL).put("error", s.error ?: JSONObject.NULL))
                    send(JSONObject().put("n", n).put("result", JSONObject().put("id", id).put("ok", true).put("sources", sources)))
                }
                else -> fail(n, id, "unknown action")
            }
        }
    }

    /** mDNS replies need a multicast lock on most Wi-Fi drivers (CHANGE_WIFI_MULTICAST_STATE). */
    private fun multicastLock(): WifiManager.MulticastLock? = try {
        ctx.getSystemService(WifiManager::class.java)?.createMulticastLock("netadmin-mdns")?.apply {
            setReferenceCounted(false)
            acquire()
        }
    } catch (_: RuntimeException) {
        null
    }

    private fun save(n: Int, name: String, mime: String, text: String) {
        val code = saveSeq.incrementAndGet()
        saves[code] = n to text
        try {
            activity.saveDocument(name, mime, code)
        } catch (e: android.content.ActivityNotFoundException) {
            saves.remove(code)
            send(JSONObject().put("n", n).put("ok", false).put("error", "No app on this device can save files"))
        }
    }

    /** Write a file the user picked in the system's save dialog. */
    fun onSaved(code: Int, uri: Uri?) {
        val (n, text) = saves.remove(code) ?: return
        if (uri == null) return send(JSONObject().put("n", n).put("ok", false).put("cancelled", true))
        io.execute {
            try {
                ctx.contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
                send(JSONObject().put("n", n).put("ok", true))
            } catch (e: Exception) {
                send(JSONObject().put("n", n).put("ok", false).put("error", Probes.short(e)))
            }
        }
    }

    fun close() {
        probes.shutdownNow()
        io.shutdownNow()
    }
}
