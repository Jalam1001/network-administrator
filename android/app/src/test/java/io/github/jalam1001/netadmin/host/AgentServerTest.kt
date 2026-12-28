package io.github.jalam1001.netadmin.host

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.Socket

/** The Android app's local server, on a normal JVM with a fake device, against the same contract as the Node agent. */
class AgentServerTest {
    private val cancelled = mutableListOf<Int>()
    private val fake = object : AgentHandler {
        override fun hostInfo() = JSONObject().put("kind", "android").put("networks", JSONArray())
        override fun run(actions: JSONArray, onResult: (JSONObject) -> Unit) {
            for (i in 0 until actions.length()) {
                val a = actions.getJSONObject(i)
                Thread { Thread.sleep(20L * i); onResult(JSONObject().put("id", a.getInt("id")).put("ok", true)) }.start()
            }
        }
        override fun cancel(ids: JSONArray) { for (i in 0 until ids.length()) cancelled += ids.getInt(i) }
    }
    private lateinit var server: AgentServer
    private var port = 0

    @Before fun up() {
        server = AgentServer(fake, "0.4.0", port = 0)
        server.start()
        port = server.boundPort
    }

    @After fun down() = server.stop()

    private class Resp(val status: Int, val headers: Map<String, String>, val body: String)

    private fun call(method: String, path: String, headers: Map<String, String> = emptyMap(), body: String? = null, host: String = "127.0.0.1:$port"): Resp {
        Socket("127.0.0.1", port).use { s ->
            val sb = StringBuilder("$method $path HTTP/1.1\r\nHost: $host\r\n")
            for ((k, v) in headers) sb.append("$k: $v\r\n")
            if (body != null) sb.append("Content-Length: ${body.toByteArray().size}\r\n")
            sb.append("\r\n")
            if (body != null) sb.append(body)
            s.getOutputStream().write(sb.toString().toByteArray())
            s.getOutputStream().flush()
            val text = s.getInputStream().readBytes().toString(Charsets.UTF_8)
            val head = text.substringBefore("\r\n\r\n").split("\r\n")
            val h = head.drop(1).associate { it.substringBefore(":").trim().lowercase() to it.substringAfter(":").trim() }
            return Resp(head[0].split(" ")[1].toInt(), h, text.substringAfter("\r\n\r\n"))
        }
    }

    private val pages = "https://jalam1001.github.io"

    @Test fun healthSaysWhoAnswers() {
        val r = call("GET", "/api/health")
        assertEquals(200, r.status)
        val j = JSONObject(r.body)
        assertEquals("netadmin-agent", j.getString("agent"))
        assertEquals("android", j.getString("server"))
        assertEquals(2, j.getInt("bridgeVersion"))
        assertEquals("0.4.0", j.getString("version"))
    }

    @Test fun onlyThePublishedPageAndLocalhostMayCall() {
        assertEquals(pages, call("GET", "/api/health", mapOf("Origin" to pages)).headers["access-control-allow-origin"])
        assertEquals(200, call("GET", "/api/health", mapOf("Origin" to "http://localhost:8080")).status)
        val evil = call("GET", "/api/health", mapOf("Origin" to "https://evil.example"))
        assertEquals(403, evil.status)
        assertNull(evil.headers["access-control-allow-origin"])
    }

    @Test fun otherHostNamesAreRefused() {
        assertEquals(421, call("GET", "/api/health", host = "evil.example:47123").status)
        assertEquals(200, call("GET", "/api/health", host = "localhost:$port").status)
        assertTrue(AgentServer.hostAllowed("127.0.0.1:47123"))
        assertFalse(AgentServer.hostAllowed("192.168.1.5:47123"))
    }

    @Test fun preflightAllowsPostFromThePage() {
        val r = call("OPTIONS", "/api/run", mapOf("Origin" to pages, "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "content-type", "Access-Control-Request-Private-Network" to "true"))
        assertEquals(204, r.status)
        assertEquals(pages, r.headers["access-control-allow-origin"])
        assertTrue(r.headers["access-control-allow-methods"]!!.contains("POST"))
        assertEquals("true", r.headers["access-control-allow-private-network"])
    }

    @Test fun postNeedsJson() {
        assertEquals(415, call("POST", "/api/run", mapOf("Content-Type" to "text/plain"), "{}").status)
        assertEquals(400, call("POST", "/api/run", mapOf("Content-Type" to "application/json"), "{").status)
    }

    @Test fun runStreamsOneLinePerAction() {
        val body = JSONObject().put("actions", JSONArray().put(JSONObject().put("id", 1)).put(JSONObject().put("id", 2)).put(JSONObject().put("id", 3)))
        val r = call("POST", "/api/run", mapOf("Content-Type" to "application/json", "Origin" to pages), body.toString())
        assertEquals(200, r.status)
        assertEquals("application/x-ndjson", r.headers["content-type"])
        val ids = r.body.trim().lines().map { JSONObject(it).getInt("id") }.sorted()
        assertEquals(listOf(1, 2, 3), ids)
    }

    @Test fun cancelAndUnknownPaths() {
        assertEquals(200, call("POST", "/api/cancel", mapOf("Content-Type" to "application/json"), """{"ids":[7,8]}""").status)
        assertEquals(listOf(7, 8), cancelled)
        assertEquals(404, call("GET", "/api/nothing").status)
    }

    @Test fun secondServerOnTheSamePortFailsCleanly() {
        val other = AgentServer(fake, "0.4.0", port = port)
        try {
            other.start()
            throw AssertionError("expected the port to be busy")
        } catch (_: java.io.IOException) { /* expected: the service reports the port as in use */ }
        assertTrue(server.running)
    }
}
