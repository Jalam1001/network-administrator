package io.github.jalam1001.netadmin

import android.os.Build
import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.net.Socket

/**
 * The Network Administrator Server on the device: started from its own
 * launcher activity, as a tap on the icon does, then used over HTTP on
 * 127.0.0.1:47123 the way the web page in a browser uses it, then stopped.
 */
@RunWith(AndroidJUnit4::class)
class ServerDeviceTest {
    private val tag = "NetAdminTest"
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    private val pages = "https://jalam1001.github.io"

    private class Resp(val status: Int, val headers: Map<String, String>, val body: String)

    private fun call(method: String, path: String, headers: Map<String, String> = emptyMap(), body: String? = null): Resp {
        Socket("127.0.0.1", 47123).use { s ->
            s.soTimeout = 20_000
            val sb = StringBuilder("$method $path HTTP/1.1\r\nHost: 127.0.0.1:47123\r\n")
            for ((k, v) in headers) sb.append("$k: $v\r\n")
            if (body != null) sb.append("Content-Length: ${body.toByteArray().size}\r\n")
            sb.append("\r\n")
            if (body != null) sb.append(body)
            s.getOutputStream().write(sb.toString().toByteArray())
            val text = s.getInputStream().readBytes().toString(Charsets.UTF_8)
            val head = text.substringBefore("\r\n\r\n").split("\r\n")
            val h = head.drop(1).associate { it.substringBefore(":").trim().lowercase() to it.substringAfter(":").trim() }
            return Resp(head[0].split(" ")[1].toInt(), h, text.substringAfter("\r\n\r\n"))
        }
    }

    private fun up(): Boolean = try { call("GET", "/api/health").status == 200 } catch (_: IOException) { false }

    @Test
    fun serverIconStartsALocalServerThatScansAndStops() {
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(ctx.packageName, "android.permission.POST_NOTIFICATIONS")
        }
        val t0 = System.currentTimeMillis()
        ActivityScenario.launch(ServerActivity::class.java)
        while (!up() && System.currentTimeMillis() - t0 < 10_000) Thread.sleep(100)
        val startMs = System.currentTimeMillis() - t0
        assertTrue("server answers after the icon is tapped", up())
        assertTrue(AgentService.running)

        val health = JSONObject(call("GET", "/api/health", mapOf("Origin" to pages)).body)
        assertEquals("android", health.getString("server"))
        assertEquals(BuildConfig.VERSION_NAME, health.getString("version"))
        Log.i(tag, "server up in $startMs ms: $health")

        assertEquals(403, call("GET", "/api/health", mapOf("Origin" to "https://evil.example")).status)
        val pre = call("OPTIONS", "/api/run", mapOf("Origin" to pages, "Access-Control-Request-Method" to "POST",
            "Access-Control-Request-Headers" to "content-type", "Access-Control-Request-Private-Network" to "true"))
        assertEquals(204, pre.status)
        assertEquals("true", pre.headers["access-control-allow-private-network"])

        val host = JSONObject(call("GET", "/api/host").body)
        val gw = host.getJSONArray("networks").let { n -> (0 until n.length()).map { n.getJSONObject(it) }.map { it.opt("gateway") }.first { it is String && it.isNotEmpty() } as String }
        val actions = JSONArray()
            .put(JSONObject().put("id", 1).put("kind", "reach").put("ip", gw).put("steps", JSONArray().put(JSONObject().put("icmp", true).put("timeoutMs", 2000)).put(JSONObject().put("tcp", 80).put("timeoutMs", 2000))))
            .put(JSONObject().put("id", 2).put("kind", "reach").put("ip", "8.8.8.8").put("steps", JSONArray().put(JSONObject().put("tcp", 53).put("timeoutMs", 300))))
        val run = call("POST", "/api/run", mapOf("Content-Type" to "application/json", "Origin" to pages), JSONObject().put("actions", actions).toString())
        val results = run.body.trim().lines().map { JSONObject(it) }.associateBy { it.getInt("id") }
        Log.i(tag, "server run: $results")
        assertTrue("gateway $gw answers through the server", results[1]!!.getBoolean("ok"))
        assertTrue("public address refused", results[2]!!.getString("error").startsWith("refused"))

        AgentService.stop(ctx)
        val t1 = System.currentTimeMillis()
        while (up() && System.currentTimeMillis() - t1 < 5_000) Thread.sleep(100)
        Log.i(tag, "server stopped in ${System.currentTimeMillis() - t1} ms")
        assertTrue("Stop ends the server", !up())
    }
}
