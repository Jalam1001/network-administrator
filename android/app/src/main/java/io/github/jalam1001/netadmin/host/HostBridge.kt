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
 * devices, answered with the server's state.
 */
class HostBridge(private val activity: MainActivity, private val main: Handler) : WebViewCompat.WebMessageListener {
    private val ctx: Context = activity.applicationContext
    private val runner = ActionRunner(ctx)
    private val networks = runner.networks
    private val io: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "netadmin-bridge").apply { isDaemon = true } }
    @Volatile private var proxy: JavaScriptReplyProxy? = null
    private val saves = HashMap<Int, Pair<Int, String>>()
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
            "saveFile" -> main.post { save(n, req.optString("name", "export.txt"), req.optString("mime", "text/plain"), req.optString("text")) }
            "server" -> server(n, req)
            "legacy" -> bg { send(JSONObject().put("n", n).put("saved", LegacyStore.read(ctx) ?: JSONObject.NULL)) }
        }
    }

    private fun serverState(): JSONObject = JSONObject()
        .put("running", AgentService.running)
        .put("error", AgentService.lastError ?: JSONObject.NULL)
        .put("lanAllowed", AgentService.lanAllowed(ctx))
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
            "forget" -> AgentService.forgetPaired(ctx)
            "newcode" -> AgentService.newCode(ctx)
        }
        // The service starts and stops on its own thread: answer once it has.
        val wait = if (req.optString("cmd") == "status") 0L else 900L
        main.postDelayed({ send(JSONObject().put("n", n).put("server", serverState())) }, wait)
    }

    fun event(name: String) = send(JSONObject().put("event", name))

    private fun send(o: JSONObject) {
        val text = o.toString()
        main.post { try { proxy?.postMessage(text) } catch (_: IllegalStateException) {} }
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
        bg {
            try {
                ctx.contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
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
            io.execute(task)
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // the bridge was closed between the check and the call
        }
    }

    fun close() {
        closed = true
        runner.close()
        io.shutdownNow()
    }
}
