package io.github.jalam1001.netadmin.host

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlin.concurrent.thread

/** Service Monitoring (v0.9.0): the probe, its limits, the copy of the core's rule, and the store. */
class MonitorTest {
    /** The Kotlin rule must give the WASM core's answer for every case the core's tests wrote down. */
    @Test fun judgeMatchesTheCore() {
        val f = listOf(File("../../tests/fixtures/svc-judge.json"), File("tests/fixtures/svc-judge.json")).first { it.exists() }
        val cases = JSONArray(f.readText())
        assertTrue(cases.length() >= 20)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val want = c.getJSONObject("verdict")
            val got = MonitorStore.judge(c.getJSONObject("expect"), c.getJSONObject("result"), c.getDouble("wallMs"))
            val what = "case $i ${c.getJSONObject("expect")} ${c.getJSONObject("result")}"
            assertEquals(what, want.getBoolean("ok"), got.getBoolean("ok"))
            assertEquals(what, want.getString("code"), got.getString("code"))
            if (want.isNull("ms")) assertTrue(what, got.isNull("ms")) else assertEquals(what, want.getDouble("ms"), got.getDouble("ms"), 1e-9)
            if (want.has("n") && !want.isNull("n")) assertEquals(what, want.getInt("n"), got.getInt("n")) else assertFalse(what, got.has("n"))
        }
        println("MonitorStore.judge matches the WASM core on ${cases.length()} cases")
    }

    private fun serve(greeting: String? = null, answer: String? = null): ServerSocket {
        val ss = ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1"))
        thread(isDaemon = true) {
            while (!ss.isClosed) {
                val s = try { ss.accept() } catch (_: Exception) { break }
                thread(isDaemon = true) {
                    s.use {
                        if (greeting != null) { it.getOutputStream().write(greeting.toByteArray()); it.getOutputStream().flush() }
                        if (answer != null) {
                            val buf = ByteArray(2048)
                            it.getInputStream().read(buf)
                            it.getOutputStream().write(answer.toByteArray()); it.getOutputStream().flush()
                        }
                        Thread.sleep(200)
                    }
                }
            }
        }
        return ss
    }

    @Test fun probesAgainstLoopback() {
        serve(answer = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").use { ss ->
            val r = Probes.svc("127.0.0.1", ss.localPort, false, "GET / HTTP/1.1\r\nHost: x\r\n\r\n".toByteArray(), 512, 3000)
            assertTrue(r.error, r.ok)
            assertTrue(String(r.data).startsWith("HTTP/1.1 200 OK"))
            assertNotNull(r.firstMs)
        }
        serve(greeting = "SSH-2.0-TestServer_1.0\r\n").use { ss ->
            val r = Probes.svc("127.0.0.1", ss.localPort, false, null, 255, 3000)
            assertEquals("SSH-2.0-TestServer_1.0\r\n", String(r.data))
        }
        serve().use { ss ->
            val r = Probes.svc("127.0.0.1", ss.localPort, false, null, 0, 3000)
            assertTrue(r.ok)
            assertEquals(0, r.data.size)
        }
        // Nothing listens: refused.
        val free = ServerSocket(0).use { it.localPort }
        val r = Probes.svc("127.0.0.1", free, false, null, 0, 2000)
        assertFalse(r.ok)
        assertEquals("refused", MonitorStore.judge(JSONObject().put("type", "connect"), JSONObject().put("ok", false).put("error", r.error), 0.0).getString("code"))
        // A server that accepts but never answers: timeout.
        serve().use { ss ->
            val t = Probes.svc("127.0.0.1", ss.localPort, false, null, 255, 1000)
            assertTrue(t.ok)
            assertEquals("closed", MonitorStore.judge(JSONObject().put("type", "prefix").put("prefix", "SSH-"), JSONObject().put("ok", true).put("rttMs", t.rttMs).put("data", ""), 0.0).getString("code"))
        }
    }

    /** HTTPS to a device with its own certificate (as a home router has) is checked, not refused. */
    @Test fun httpsWithTheDevicesOwnCertificate() {
        val made = CertMaker.make(listOf("127.0.0.1"))
        val pw = "t".toCharArray()
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(made.keyStore(pw), pw) }
        val ctx = SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
        val ss = ctx.serverSocketFactory.createServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1")) as SSLServerSocket
        thread(isDaemon = true) {
            try {
                ss.accept().use { s ->
                    s.getInputStream().read(ByteArray(1024))
                    s.getOutputStream().write("HTTP/1.1 302 Found\r\nLocation: /login\r\n\r\n".toByteArray()); s.getOutputStream().flush()
                }
            } catch (_: Exception) {}
        }
        ss.use {
            val r = Probes.svc("127.0.0.1", ss.localPort, true, "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".toByteArray(), 512, 5000)
            assertTrue(r.error, r.ok)
            val c = MonitorStore.judge(JSONObject().put("type", "http").put("below", 500), JSONObject().put("ok", true).put("rttMs", r.rttMs).put("firstMs", r.firstMs).put("data", java.util.Base64.getEncoder().encodeToString(r.data)), 0.0)
            assertTrue(c.toString(), c.getBoolean("ok"))
            assertEquals(302, c.getInt("n"))
        }
    }

    @Test fun limits() {
        assertNotNull(Rules.checkSvc("8.8.8.8", 80, null, 0, 1000))
        assertNotNull(Rules.checkSvc("192.168.1.2", 0, null, 0, 1000))
        assertNotNull(Rules.checkSvc("192.168.1.2", 80, null, 0, 60_000))
        assertNotNull(Rules.checkSvc("192.168.1.2", 80, ByteArray(600), 0, 1000))
        assertNotNull(Rules.checkSvc("192.168.1.2", 80, null, 5000, 1000))
        assertNull(Rules.checkSvc("192.168.1.2", 80, ByteArray(100), 512, 5000))
    }

    private class Mem : MonitorStore.Io {
        var text: String? = null
        override fun load() = text
        override fun save(text: String) { this.text = text }
    }

    private fun service(id: String, down: Int = 2, notify: String = "both") = JSONObject()
        .put("service", JSONObject().put("id", id).put("name", "NAS $id").put("kind", "tcp").put("address", "192.168.1.31").put("port", 22)
            .put("intervalMin", 5).put("timeoutS", 5).put("downAfter", down).put("notify", notify))
        .put("plan", JSONObject().put("action", JSONObject().put("kind", "svc").put("ip", "192.168.1.31").put("port", 22)).put("expect", JSONObject().put("type", "connect")))
        .put("target", "192.168.1.31:22")

    private fun c(at: Long, ok: Boolean) = JSONObject().put("at", at).put("ok", ok).put("ms", if (ok) 10.0 else JSONObject.NULL).put("code", if (ok) "answered" else "timeout")

    @Test fun newServicesFromTheScreenGetTheirOwnIds() {
        val st = MonitorStore(Mem())
        val a = service("x").apply { getJSONObject("service").put("id", JSONObject.NULL) }
        val b = service("y").apply { getJSONObject("service").put("id", JSONObject.NULL) }
        val ia = st.save(a, 1000L).getString("id")
        val ib = st.save(b, 2000L).getString("id")
        assertTrue(ia, ia.startsWith("s") && ia != "null")
        assertTrue("two new services stay two: $ia $ib", ia != ib && st.services().size == 2)
        assertEquals(ia, st.services()[0].getString("id"))
    }

    @Test fun storeKeepsChecksAndSaysWhatChanged() {
        val io = Mem()
        val st = MonitorStore(io)
        val m = 60_000L
        val t = 100L * 86_400_000L
        assertTrue(st.save(service("a"), t).getBoolean("ok"))
        val public = service("b").apply { getJSONObject("service").put("address", "8.8.8.8"); getJSONObject("plan").getJSONObject("action").put("ip", "8.8.8.8") }
        assertEquals("not_local", st.save(public, t).getString("error"))
        assertEquals(1, st.due(t).first.size)
        assertNull(st.record("a", c(t - 31L * 86_400_000L, true), t - 31L * 86_400_000L))
        assertNull(st.record("a", c(t, true), t))
        assertEquals("the 31-day-old check is dropped", 1, st.checks("a").length())
        assertEquals(0, st.due(t + m).first.size)
        assertEquals(t + 5 * m, st.due(t + m).second)
        assertNull(st.record("a", c(t + 5 * m, false), t + 5 * m))
        val down = st.record("a", c(t + 10 * m, false), t + 10 * m)
        assertEquals("down", down?.kind)
        assertTrue(down!!.notify)
        assertEquals(listOf("NAS a"), st.downNames())
        val up = st.record("a", c(t + 15 * m, true), t + 15 * m)
        assertEquals("up", up?.kind)
        assertEquals(t + 5 * m, up?.downSince)
        // Kept across a restart.
        assertEquals(4, MonitorStore(io).checks("a").length())
        // Notify "down only": no alert when it comes back.
        st.save(service("q", down = 1, notify = "down"), t)
        assertTrue(st.record("q", c(t, false), t)!!.notify)
        assertFalse(st.record("q", c(t + m, true), t + m)!!.notify)
        st.pause("a", true)
        assertEquals("paused", MonitorStore.status(st.services().first { it.getString("id") == "a" }, st.checks("a")))
        assertTrue(st.due(t + 60 * m).first.none { it.getString("id") == "a" })
        assertEquals("check now covers every service that is not paused", 1, st.due(t + 60 * m, force = emptySet()).first.size)
        for (i in 0 until MonitorStore.MAX_SERVICES) st.save(service("x$i"), t)
        assertEquals(MonitorStore.MAX_SERVICES, st.services().size)
        assertEquals("too_many", st.save(service("y"), t).getString("error"))
        st.delete("q")
        assertEquals(0, st.checks("q").length())
    }
}
