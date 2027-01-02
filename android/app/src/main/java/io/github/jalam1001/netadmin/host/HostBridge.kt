package io.github.jalam1001.netadmin.host

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import io.github.jalam1001.netadmin.AgentService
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
 * legacy (v0.3.0 saved result), appInfo, server {cmd: status | start |
 * stop | lan (on) | newcode | forget}: the phone server and its switch for other
 * devices, answered with the server's state. remote {req}: Remote
 * Administration (v0.8.0), the calls of [SshRemote.call]; a terminal's output
 * comes as messages {remote: {sid, type, ...}}.
 * monitor {req}: Service Monitoring (v0.9.0), [io.github.jalam1001.netadmin.MonitorService.handle];
 * after each round of checks the page gets the event monitorChanged.
 */
class HostBridge(private val activity: MainActivity, private val main: Handler) : WebViewCompat.WebMessageListener {
    private val ctx: Context = activity.applicationContext
    private val runner = ActionRunner(ctx)
    private val networks = runner.networks
    private val io: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "netadmin-bridge").apply { isDaemon = true } }
    @Volatile private var proxy: JavaScriptReplyProxy? = null
    private val saves = HashMap<Int, Pair<Int, ByteArray>>()
    private val remote by lazy { SshRemote(Vaults.get(ctx), "direct") }
    private val saveSeq = AtomicInteger(MainActivity.REQ_SAVE_BASE)

    override fun onPostMessage(view: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, reply: JavaScriptReplyProxy) {
        if (!isMainFrame || closed) return
        proxy = reply
        val req = try {
            JSONObject(message.data ?: return)
        } catch (_: Exception) {
            return
        }
        val n = req.optInt("n")
        when (req.optString("op")) {
            "hostInfo" -> bg { send(JSONObject().put("n", n).put("info", networks.hostInfo())) }
            "appInfo" -> send(JSONObject().put("n", n).put("version", BuildConfig.VERSION_NAME).put("platform", networks.platform()))
            "run" -> runner.run(req.optJSONArray("actions") ?: JSONArray()) { r -> send(JSONObject().put("n", n).put("result", r)) }
            "cancel" -> runner.cancel(req.optJSONArray("ids") ?: JSONArray())
            "saveFile" -> main.post {
                // Text exports, or a file downloaded from a host (base64).
                val bytes = if (req.has("data64")) try { android.util.Base64.decode(req.optString("data64"), android.util.Base64.NO_WRAP) } catch (_: Exception) { ByteArray(0) }
                    else req.optString("text").toByteArray(Charsets.UTF_8)
                save(n, req.optString("name", "export.txt"), req.optString("mime", "text/plain"), bytes)
            }
            "remote" -> bg {
                val r = req.optJSONObject("req") ?: JSONObject()
                val answer = if (r.optString("op") == "shellOpen") {
                    var sid = ""
                    val pending = ArrayList<JSONObject>()
                    val o = remote.shellOpen(r.optJSONObject("host"), r.optJSONObject("auth"), r.optInt("cols", 80), r.optInt("rows", 24)) { e ->
                        synchronized(pending) { if (sid.isEmpty()) { pending.add(e); return@shellOpen } }
                        send(JSONObject().put("remote", JSONObject(e.toString()).put("sid", sid)))
                    }
                    synchronized(pending) {
                        sid = o.optString("sid")
                        send(JSONObject().put("n", n).put("result", o))
                        for (e in pending) send(JSONObject().put("remote", JSONObject(e.toString()).put("sid", sid)))
                    }
                    null
                } else remote.call(r)
                if (answer != null) send(JSONObject().put("n", n).put("result", answer))
            }
            "monitor" -> {
                val r = req.optJSONObject("req") ?: JSONObject()
                if (r.optString("op") == "start") main.post {
                    activity.startMonitoring { bg { send(JSONObject().put("n", n).put("result", io.github.jalam1001.netadmin.MonitorService.handle(ctx, JSONObject().put("op", "state")).put("notifications", activity.notificationsAllowed()))) } }
                } else bg { send(JSONObject().put("n", n).put("result", io.github.jalam1001.netadmin.MonitorService.handle(ctx, r).put("notifications", activity.notificationsAllowed()))) }
            }
            "server" -> server(n, req)
            "legacy" -> bg { send(JSONObject().put("n", n).put("saved", LegacyStore.read(ctx) ?: JSONObject.NULL)) }
        }
    }

    private fun serverState(): JSONObject = JSONObject()
        .put("running", AgentService.running)
        .put("error", AgentService.lastError ?: JSONObject.NULL)
        .put("lanAllowed", AgentService.lanAllowed(ctx))
        .put("sshAllowed", AgentService.sshAllowed(ctx))
        .put("lanAddress", AgentService.lanAddress ?: JSONObject.NULL)
        .put("lanCode", AgentService.lanCode ?: JSONObject.NULL)
        .put("lanFingerprint", AgentService.lanFingerprint ?: JSONObject.NULL)
        .put("lanError", AgentService.lanError ?: JSONObject.NULL)
        .put("paired", AgentService.pairedCount)

    private fun server(n: Int, req: JSONObject) {
        when (req.optString("cmd")) {
            "start" -> AgentService.start(ctx)
            "stop" -> AgentService.stop(ctx)
            "lan" -> AgentService.setLanAllowed(ctx, req.optBoolean("on", false))
            "ssh" -> AgentService.setSshAllowed(ctx, req.optBoolean("on", false))
            "forget" -> AgentService.forgetPaired(ctx)
            "newcode" -> AgentService.newCode(ctx)
        }
        // The service starts and stops on its own thread: answer once it has.
        val wait = if (req.optString("cmd") == "status") 0L else 900L
        main.postDelayed({ send(JSONObject().put("n", n).put("server", serverState())) }, wait)
    }

    fun event(name: String) = send(JSONObject().put("event", name))

    /** Service Monitoring tells the page after each round, so the screen redraws. */
    private val monitorListener: () -> Unit = { event("monitorChanged") }
    init { io.github.jalam1001.netadmin.MonitorService.listeners.add(monitorListener) }

    private fun send(o: JSONObject) {
        val text = o.toString()
        main.post { try { proxy?.postMessage(text) } catch (_: Exception) {} }
    }

    private fun save(n: Int, name: String, mime: String, data: ByteArray) {
        val code = saveSeq.incrementAndGet()
        saves[code] = n to data
        try {
            activity.saveDocument(name, mime, code)
        } catch (e: android.content.ActivityNotFoundException) {
            saves.remove(code)
            send(JSONObject().put("n", n).put("ok", false).put("error", "No app on this device can save files"))
        }
    }

    /** Write a file the user picked in the system's save dialog. */
    fun onSaved(code: Int, uri: Uri?) {
        val (n, data) = saves.remove(code) ?: return
        if (uri == null) return send(JSONObject().put("n", n).put("ok", false).put("cancelled", true))
        bg {
            try {
                ctx.contentResolver.openOutputStream(uri, "wt")?.use { it.write(data) }
                send(JSONObject().put("n", n).put("ok", true))
            } catch (e: Exception) {
                send(JSONObject().put("n", n).put("ok", false).put("error", Probes.short(e)))
            }
        }
    }

    @Volatile private var closed = false

    /** Work off the main thread; a message that arrives while the screen closes is dropped, not a crash. */
    private fun bg(task: () -> Unit) {
        if (closed) return
        try {
            // A throw on a pool thread would end the whole app, so every task is guarded.
            io.execute { try { task() } catch (t: Throwable) { android.util.Log.w("NetAdmin", "background task failed", t) } }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // the bridge was closed between the check and the call
        }
    }

    fun close() {
        closed = true
        io.github.jalam1001.netadmin.MonitorService.listeners.remove(monitorListener)
        runner.close()
        try { remote.closeAll() } catch (_: Exception) {}
        io.shutdownNow()
    }
}
