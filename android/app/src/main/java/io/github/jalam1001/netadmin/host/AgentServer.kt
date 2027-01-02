package io.github.jalam1001.netadmin.host

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext

/** What the server needs from the device. [ActionRunner] on Android; a fake in the JVM tests. */
interface AgentHandler {
    fun hostInfo(): JSONObject
    fun run(actions: JSONArray, onResult: (JSONObject) -> Unit)
    fun cancel(ids: JSONArray)
}

/**
 * The local server that lets a browser on this phone use the app's network
 * code: the same interface as the Node agent (backend/netadmin-agent.mjs) on
 * a computer, on 127.0.0.1:47123, so the web page works with either.
 *
 *   GET  /api/health   who is answering
 *   GET  /api/host     this device's networks
 *   POST /api/run      {actions}: one JSON answer per line, as each finishes
 *   POST /api/cancel   {ids}
 *
 * Only loopback can connect (the socket is bound to 127.0.0.1). Browsers may
 * call it only from the published web app or from a page on this device's
 * localhost (Origin check, CORS); requests must name 127.0.0.1 or localhost
 * as the host (DNS rebinding guard); POST bodies must be JSON, which forces
 * a CORS preflight. Every action is checked by [Rules] in the handler.
 * Plain sockets, no libraries, so it runs on a normal JVM for the tests.
 *
 * With [lan] it is instead the server for other devices on the network
 * (off unless the user allows it): https on every address on port 47124,
 * with the phone's own certificate ([CertMaker]). There a device must pair
 * first: POST /api/pair {code} with the code the app shows returns a token,
 * and every request but health, pair and the web app's own files must carry
 * it (Authorization: Bearer). It also serves the web app itself, so a
 * browser can open https://<phone address>:47124/ directly.
 */
class AgentServer(
    private val handler: AgentHandler,
    private val version: String,
    private val port: Int = DEFAULT_PORT,
    private val extraOrigins: Set<String> = emptySet(),
    private val lan: Lan? = null,
) {
    /** Settings for the network (other devices) server. [files] reads one of the web app's files, or null. */
    class Lan(val ssl: SSLContext, val pairing: Pairing, val files: ((String) -> ByteArray?)? = null, val remote: ((JSONObject) -> JSONObject)? = null, val monitor: ((JSONObject) -> JSONObject)? = null)

    companion object {
        const val DEFAULT_PORT = 47123
        const val LAN_PORT = 47124
        const val BRIDGE_VERSION = 2
        const val MAX_CONNECTIONS = 32
        const val MAX_BODY = 1_000_000
        /** Remote Administration uploads (16 MB at most, in base64). */
        const val MAX_REMOTE_BODY = 23_000_000
        const val MAX_HEAD = 16_384
        const val RUN_TIMEOUT_S = 300L
        val DEFAULT_ORIGINS = setOf("https://jalam1001.github.io")
        private val LOCAL_ORIGIN = Regex("^http://(localhost|127\\.0\\.0\\.1)(:\\d+)?$")
        private val LOOPBACK_HOST = Regex("^(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$", RegexOption.IGNORE_CASE)

        fun originAllowed(origin: String?, extra: Set<String> = emptySet()): Boolean =
            origin == null || origin in DEFAULT_ORIGINS || origin in extra || LOCAL_ORIGIN.matches(origin)

        fun hostAllowed(host: String?): Boolean = host != null && LOOPBACK_HOST.matches(host.trim())

        private val IP_HOST = Regex("^(\\d{1,3}(\\.\\d{1,3}){3}|\\[[0-9a-fA-F:.]+\\])(:\\d+)?$")

        /** On the network server the host must be an address (with the right certificate), never a name: DNS rebinding guard. */
        fun lanHostAllowed(host: String?): Boolean = host != null && (IP_HOST.matches(host.trim()) || LOOPBACK_HOST.matches(host.trim()))

        val TYPES = mapOf("html" to "text/html; charset=utf-8", "js" to "text/javascript; charset=utf-8", "mjs" to "text/javascript; charset=utf-8",
            "css" to "text/css; charset=utf-8", "wasm" to "application/wasm", "json" to "application/json", "webmanifest" to "application/manifest+json",
            "svg" to "image/svg+xml", "png" to "image/png", "ico" to "image/x-icon", "txt" to "text/plain; charset=utf-8")
    }

    private var socket: ServerSocket? = null
    private val pool: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "netadmin-server").apply { isDaemon = true } }
    private val slots = Semaphore(MAX_CONNECTIONS)
    @Volatile var boundPort: Int = -1
        private set

    val running get() = socket?.isClosed == false

    /** Throws IOException if the port is taken (for example by the Node agent in Termux). */
    @Synchronized
    fun start() {
        if (running) return
        val s = if (lan != null) lan.ssl.serverSocketFactory.createServerSocket(port, 50, InetAddress.getByName("0.0.0.0"))
        else ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))
        socket = s
        boundPort = s.localPort
        pool.execute {
            while (!s.isClosed) {
                val c = try { s.accept() } catch (_: IOException) { break }
                if (!slots.tryAcquire()) { c.close(); continue }
                pool.execute { try { serve(c) } finally { slots.release() } }
            }
        }
    }

    @Synchronized
    fun stop() {
        try { socket?.close() } catch (_: IOException) {}
        socket = null
    }

    private class Request(val method: String, val path: String, val headers: Map<String, String>, val body: ByteArray)

    private fun readHead(input: InputStream): Pair<String, Map<String, String>>? {
        val buf = ByteArrayOutputStream()
        var last4 = 0
        while (true) {
            val b = input.read()
            if (b < 0) return null
            buf.write(b)
            last4 = (last4 shl 8) or b
            if (last4 == 0x0d0a0d0a) break
            if (buf.size() > MAX_HEAD) return null
        }
        val lines = buf.toString("ISO-8859-1").split("\r\n").filter { it.isNotEmpty() }
        if (lines.isEmpty()) return null
        val headers = HashMap<String, String>()
        for (l in lines.drop(1)) {
            val i = l.indexOf(':')
            if (i > 0) headers[l.substring(0, i).trim().lowercase()] = l.substring(i + 1).trim()
        }
        return lines[0] to headers
    }

    private fun serve(c: Socket) {
        // A browser that does not (yet) trust the certificate ends the handshake here.
        try { serveOne(c) } catch (_: IOException) {} catch (_: RuntimeException) {}
    }

    private fun serveOne(c: Socket) {
        c.use { sock ->
            sock.soTimeout = 15_000
            val input = BufferedInputStream(sock.getInputStream())
            val out = sock.getOutputStream()
            val (line, headers) = readHead(input) ?: return
            val parts = line.split(" ")
            if (parts.size < 2) return
            if (headers["transfer-encoding"]?.contains("chunked", true) == true) return respond(out, 411, cors(headers), err("length_required"))
            val len = headers["content-length"]?.toIntOrNull() ?: 0
            val limit = if (parts[1].substringBefore('?') == "/api/remote") MAX_REMOTE_BODY else MAX_BODY
            if (len < 0 || len > limit) return respond(out, 413, cors(headers), JSONObject().put("ok", false).put("error", "too_large"))
            val body = ByteArray(len)
            var got = 0
            while (got < len) {
                val n = input.read(body, got, len - got)
                if (n < 0) return
                got += n
            }
            handle(Request(parts[0].uppercase(), parts[1].substringBefore('?'), headers, body), out)
        }
    }

    /** The page the phone serves itself is allowed too: https://<the address it was opened at>. */
    private fun allowed(h: Map<String, String>): Boolean {
        val origin = h["origin"]
        if (originAllowed(origin, extraOrigins)) return true
        return lan != null && h["host"] != null && origin == "https://${h["host"]!!.trim()}"
    }

    private fun cors(h: Map<String, String>): Map<String, String> {
        val origin = h["origin"] ?: return emptyMap()
        return if (allowed(h)) mapOf("Access-Control-Allow-Origin" to origin, "Vary" to "Origin") else emptyMap()
    }

    private fun bearer(h: Map<String, String>): String? = h["authorization"]?.trim()?.takeIf { it.startsWith("Bearer ", true) }?.substring(7)?.trim()

    /** One of the web app's own files, for a browser that opens the phone's address. */
    private fun file(r: Request, out: OutputStream): Boolean {
        val files = lan?.files ?: return false
        if (r.method != "GET" || r.path.startsWith("/api/")) return false
        val rel = if (r.path == "/" || r.path.isEmpty()) "index.html" else r.path.removePrefix("/")
        val bytes = if (rel.split('/').any { it == ".." || it.isEmpty() }) null else files(rel)
        if (bytes == null) { respond(out, 404, emptyMap(), err("not_found")); return true }
        val type = TYPES[rel.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"
        write(out, 200, mapOf("X-Content-Type-Options" to "nosniff"), type, bytes, cache = "no-cache")
        return true
    }

    private fun handle(r: Request, out: OutputStream) {
        val cors = cors(r.headers)
        if (!(if (lan != null) lanHostAllowed(r.headers["host"]) else hostAllowed(r.headers["host"]))) return respond(out, 421, cors, err("host_not_allowed"))
        if (file(r, out)) return
        if (!allowed(r.headers)) return respond(out, 403, cors, err("origin_not_allowed"))
        if (r.method == "OPTIONS") {
            val h = LinkedHashMap(cors)
            h["Access-Control-Allow-Methods"] = "GET, POST"
            h["Access-Control-Allow-Headers"] = "content-type, authorization"
            h["Access-Control-Max-Age"] = "600"
            // Chrome's Private Network Access preflight (older versions).
            if (r.headers.containsKey("access-control-request-private-network")) h["Access-Control-Allow-Private-Network"] = "true"
            return write(out, 204, h, null, ByteArray(0))
        }
        var json = JSONObject()
        if (r.method == "POST") {
            if (r.headers["content-type"]?.startsWith("application/json") != true) return respond(out, 415, cors, err("json_required"))
            json = try { if (r.body.isEmpty()) JSONObject() else JSONObject(String(r.body, Charsets.UTF_8)) } catch (_: Exception) { return respond(out, 400, cors, err("bad_json")) }
        }
        val key = "${r.method} ${r.path}"
        if (lan != null) {
            if (key == "POST /api/pair") {
                if (lan.pairing.locked) return respond(out, 429, cors, err("try_later"))
                val t = lan.pairing.pair(json.optString("code", ""))
                return if (t != null) respond(out, 200, cors, JSONObject().put("ok", true).put("token", t))
                else respond(out, 403, cors, err("wrong_code"))
            }
            if (key != "GET /api/health" && !lan.pairing.valid(bearer(r.headers))) return respond(out, 401, cors, err("not_paired"))
        }
        if (r.method == "GET" && r.path.startsWith("/api/speed/")) return speed(out, cors, r.path.removePrefix("/api/speed/").toLongOrNull())
        when (key) {
            "GET /api/health" -> respond(out, 200, cors, JSONObject().put("ok", true).put("agent", "netadmin-agent").put("server", "android")
                .put("version", version).put("bridgeVersion", BRIDGE_VERSION).apply {
                    if (lan != null) put("lan", true).put("paired", lan.pairing.valid(bearer(r.headers)))
                })
            "GET /api/host" -> respond(out, 200, cors, handler.hostInfo())
            "POST /api/run" -> run(out, cors, json.optJSONArray("actions") ?: JSONArray())
            // Remote Administration (v0.8.0): only on the network server, so only for paired browsers (the
            // token was checked above), and only while the user's switch for it is on. The local server on
            // 127.0.0.1 never does SSH: any app on this phone could reach it without pairing.
            "POST /api/remote" -> {
                val rm = lan?.remote ?: return respond(out, 403, cors, err("remote_needs_pairing"))
                respond(out, 200, cors, rm(json))
            }
            // Service Monitoring (v0.9.0): the phone's own monitoring, for paired browsers only (as above).
            "POST /api/monitor" -> {
                val m = lan?.monitor ?: return respond(out, 403, cors, err("monitor_needs_pairing"))
                respond(out, 200, cors, m(json))
            }
            "POST /api/cancel" -> {
                handler.cancel(json.optJSONArray("ids") ?: JSONArray())
                respond(out, 200, cors, JSONObject().put("ok", true))
            }
            else -> respond(out, 404, cors, err("not_found"))
        }
    }

    private fun err(code: String) = JSONObject().put("ok", false).put("error", code)

    /** Diagnostics, Local speed (v0.7.0): n bytes of zeros, at most 100 MB, for the page to time. */
    private fun speed(out: OutputStream, cors: Map<String, String>, n: Long?) {
        if (n == null || n < 1 || n > 100_000_000L) return respond(out, 400, cors, err("bad_size"))
        val sb = StringBuilder("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: $n\r\n")
        for ((k, v) in cors) sb.append("$k: $v\r\n")
        sb.append("\r\n")
        val chunk = ByteArray(65536)
        try {
            synchronized(out) {
                out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
                var left = n
                while (left > 0) {
                    val k = minOf(left, chunk.size.toLong()).toInt()
                    out.write(chunk, 0, k)
                    left -= k
                }
                out.flush()
            }
        } catch (_: IOException) { /* the page went away */ }
    }

    /** One answer per line as each action finishes; the connection closes after the last one. */
    private fun run(out: OutputStream, cors: Map<String, String>, all: JSONArray) {
        val actions = JSONArray()
        for (i in 0 until minOf(all.length(), 2048)) actions.put(all.opt(i))
        write(out, 200, cors, "application/x-ndjson", null)
        if (actions.length() == 0) return
        val left = CountDownLatch(actions.length())
        handler.run(actions) { res ->
            synchronized(out) {
                try {
                    out.write((res.toString() + "\n").toByteArray(Charsets.UTF_8))
                    out.flush()
                } catch (_: IOException) { /* the page went away */ }
            }
            left.countDown()
        }
        left.await(RUN_TIMEOUT_S, TimeUnit.SECONDS)
    }

    private fun respond(out: OutputStream, code: Int, cors: Map<String, String>, body: JSONObject) =
        write(out, code, cors, "application/json", body.toString().toByteArray(Charsets.UTF_8))

    private fun write(out: OutputStream, code: Int, extra: Map<String, String>, type: String?, body: ByteArray?, cache: String = "no-store") {
        val reason = mapOf(200 to "OK", 204 to "No Content", 400 to "Bad Request", 401 to "Unauthorized", 403 to "Forbidden", 404 to "Not Found", 411 to "Length Required",
            413 to "Payload Too Large", 415 to "Unsupported Media Type", 421 to "Misdirected Request", 429 to "Too Many Requests")[code] ?: "Error"
        val sb = StringBuilder("HTTP/1.1 $code $reason\r\n")
        if (type != null) sb.append("Content-Type: $type\r\n")
        sb.append("Cache-Control: $cache\r\nConnection: close\r\n")
        if (body != null) sb.append("Content-Length: ${body.size}\r\n")
        for ((k, v) in extra) sb.append("$k: $v\r\n")
        sb.append("\r\n")
        try {
            synchronized(out) {
                out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
                if (body != null) out.write(body)
                out.flush()
            }
        } catch (_: SocketException) {}
    }
}
