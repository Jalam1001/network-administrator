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
 */
class AgentServer(
    private val handler: AgentHandler,
    private val version: String,
    private val port: Int = DEFAULT_PORT,
    private val extraOrigins: Set<String> = emptySet(),
) {
    companion object {
        const val DEFAULT_PORT = 47123
        const val BRIDGE_VERSION = 2
        const val MAX_CONNECTIONS = 32
        const val MAX_BODY = 1_000_000
        const val MAX_HEAD = 16_384
        const val RUN_TIMEOUT_S = 300L
        val DEFAULT_ORIGINS = setOf("https://jalam1001.github.io")
        private val LOCAL_ORIGIN = Regex("^http://(localhost|127\\.0\\.0\\.1)(:\\d+)?$")
        private val LOOPBACK_HOST = Regex("^(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$", RegexOption.IGNORE_CASE)

        fun originAllowed(origin: String?, extra: Set<String> = emptySet()): Boolean =
            origin == null || origin in DEFAULT_ORIGINS || origin in extra || LOCAL_ORIGIN.matches(origin)

        fun hostAllowed(host: String?): Boolean = host != null && LOOPBACK_HOST.matches(host.trim())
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
        val s = ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))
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
        c.use { sock ->
            sock.soTimeout = 15_000
            val input = BufferedInputStream(sock.getInputStream())
            val out = sock.getOutputStream()
            val (line, headers) = readHead(input) ?: return
            val parts = line.split(" ")
            if (parts.size < 2) return
            val len = headers["content-length"]?.toIntOrNull() ?: 0
            if (len < 0 || len > MAX_BODY) return respond(out, 413, cors(headers), JSONObject().put("ok", false).put("error", "too_large"))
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

    private fun cors(h: Map<String, String>): Map<String, String> {
        val origin = h["origin"] ?: return emptyMap()
        return if (originAllowed(origin, extraOrigins)) mapOf("Access-Control-Allow-Origin" to origin, "Vary" to "Origin") else emptyMap()
    }

    private fun handle(r: Request, out: OutputStream) {
        val cors = cors(r.headers)
        if (!originAllowed(r.headers["origin"], extraOrigins)) return respond(out, 403, cors, err("origin_not_allowed"))
        if (!hostAllowed(r.headers["host"])) return respond(out, 421, cors, err("host_not_allowed"))
        if (r.method == "OPTIONS") {
            val h = LinkedHashMap(cors)
            h["Access-Control-Allow-Methods"] = "GET, POST"
            h["Access-Control-Allow-Headers"] = "content-type"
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
        when ("${r.method} ${r.path}") {
            "GET /api/health" -> respond(out, 200, cors, JSONObject().put("ok", true).put("agent", "netadmin-agent").put("server", "android")
                .put("version", version).put("bridgeVersion", BRIDGE_VERSION))
            "GET /api/host" -> respond(out, 200, cors, handler.hostInfo())
            "POST /api/run" -> run(out, cors, json.optJSONArray("actions") ?: JSONArray())
            "POST /api/cancel" -> {
                handler.cancel(json.optJSONArray("ids") ?: JSONArray())
                respond(out, 200, cors, JSONObject().put("ok", true))
            }
            else -> respond(out, 404, cors, err("not_found"))
        }
    }

    private fun err(code: String) = JSONObject().put("ok", false).put("error", code)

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

    private fun write(out: OutputStream, code: Int, extra: Map<String, String>, type: String?, body: ByteArray?) {
        val reason = mapOf(200 to "OK", 204 to "No Content", 400 to "Bad Request", 403 to "Forbidden", 404 to "Not Found",
            413 to "Payload Too Large", 415 to "Unsupported Media Type", 421 to "Misdirected Request")[code] ?: "Error"
        val sb = StringBuilder("HTTP/1.1 $code $reason\r\n")
        if (type != null) sb.append("Content-Type: $type\r\n")
        sb.append("Cache-Control: no-store\r\nConnection: close\r\n")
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
