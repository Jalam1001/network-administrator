package io.github.jalam1001.netadmin.host

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.URL
import java.security.KeyStore
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory

/** The phone server for other devices: https with the phone's own certificate, pairing, and the web app's files. */
class LanServerTest {
    private val fake = object : AgentHandler {
        override fun hostInfo() = JSONObject().put("kind", "android").put("networks", JSONArray())
        override fun run(actions: JSONArray, onResult: (JSONObject) -> Unit) {
            for (i in 0 until actions.length()) onResult(JSONObject().put("id", actions.getJSONObject(i).getInt("id")).put("ok", true))
        }
        override fun cancel(ids: JSONArray) {}
    }
    private val made = CertMaker.make(listOf("127.0.0.1", "192.168.1.37"))
    private val pw = "test".toCharArray()
    private var now = 1_000_000L
    private val pairing = Pairing(MemoryTokenStore(), clock = { now })
    private val files = mapOf("index.html" to "<!doctype html><title>Network Administrator</title>", "js/app.js" to "export {};")
    private lateinit var server: AgentServer
    private var port = 0
    /** A client that trusts this certificate and nothing else, like a browser after the user chose to trust it. */
    private lateinit var trusting: SSLContext

    @Before fun up() {
        val kmf = javax.net.ssl.KeyManagerFactory.getInstance(javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm()).apply { init(made.keyStore(pw), pw) }
        val ssl = SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
        server = AgentServer(fake, "0.4.0", port = 0, lan = AgentServer.Lan(ssl, pairing, files = { p -> files[p]?.toByteArray() }))
        server.start()
        port = server.boundPort
        val ts = KeyStore.getInstance("PKCS12").apply { load(null, null); setCertificateEntry("phone", made.cert) }
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(ts) }
        trusting = SSLContext.getInstance("TLS").apply { init(null, tmf.trustManagers, null) }
    }

    @After fun down() = server.stop()

    private class Resp(val status: Int, val headers: Map<String, String>, val body: String)

    /** Raw https request (HttpsURLConnection drops Origin and the CORS headers). The host check stays on: the certificate must name 127.0.0.1. */
    private fun call(method: String, path: String, headers: Map<String, String> = emptyMap(), body: String? = null): Resp {
        (trusting.socketFactory.createSocket("127.0.0.1", port) as SSLSocket).use { s ->
            s.sslParameters = s.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            val sb = StringBuilder("$method $path HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n")
            for ((k, v) in headers) sb.append("$k: $v\r\n")
            if (body != null) sb.append("Content-Type: application/json\r\nContent-Length: ${body.toByteArray().size}\r\n")
            sb.append("\r\n")
            if (body != null) sb.append(body)
            s.outputStream.write(sb.toString().toByteArray())
            s.outputStream.flush()
            val text = s.inputStream.readBytes().toString(Charsets.UTF_8)
            val head = text.substringBefore("\r\n\r\n").split("\r\n")
            val h = head.drop(1).associate { it.substringBefore(":").trim().lowercase() to it.substringAfter(":").trim() }
            return Resp(head[0].split(" ")[1].toInt(), h, text.substringAfter("\r\n\r\n"))
        }
    }

    private fun pair(code: String) = call("POST", "/api/pair", mapOf("Origin" to "https://jalam1001.github.io"), JSONObject().put("code", code).toString())

    @Test fun certificateNamesThePhoneAndOnlyServesServers() {
        val names = CertMaker.names(made.cert)
        assertTrue(names.containsAll(listOf("127.0.0.1", "192.168.1.37", "localhost")))
        assertEquals(listOf("1.3.6.1.5.5.7.3.1"), made.cert.extendedKeyUsage)
        assertEquals(-1, made.cert.basicConstraints) // not a certificate authority
        assertTrue(made.cert.notAfter.time - made.cert.notBefore.time <= (CertMaker.DAYS + 1) * 86_400_000L)
        assertEquals(95, made.fingerprint.length) // 32 bytes as AA:BB:...
    }

    @Test fun aBrowserThatDoesNotTrustTheCertificateCannotConnect() {
        val c = URL("https://127.0.0.1:$port/api/health").openConnection() as HttpsURLConnection
        var refused = false
        try { c.responseCode } catch (_: SSLHandshakeException) { refused = true } catch (_: javax.net.ssl.SSLException) { refused = true }
        assertTrue("a client with the normal trust store refuses the phone's own certificate", refused)
    }

    @Test fun healthAnswersBeforePairingAndSaysSo() {
        val r = call("GET", "/api/health", mapOf("Origin" to "https://jalam1001.github.io"))
        assertEquals(200, r.status)
        val j = JSONObject(r.body)
        assertEquals("android", j.getString("server"))
        assertTrue(j.getBoolean("lan"))
        assertFalse(j.getBoolean("paired"))
        assertEquals("https://jalam1001.github.io", r.headers["access-control-allow-origin"])
    }

    @Test fun nothingButHealthWithoutPairing() {
        assertEquals(401, call("GET", "/api/host").status)
        assertEquals(401, call("POST", "/api/run", body = """{"actions":[]}""").status)
        assertEquals(401, call("GET", "/api/host", mapOf("Authorization" to "Bearer " + "0".repeat(64))).status)
    }

    @Test fun theRightCodeGivesATokenThatWorksAndTheCodeStays() {
        val first = pairing.code
        assertEquals(403, pair(if (first == "000000") "000001" else "000000").status)
        val r = pair(first)
        assertEquals(200, r.status)
        val token = JSONObject(r.body).getString("token")
        assertEquals(64, token.length)
        assertEquals("the code stays the same after a pairing", first, pairing.code)
        val second = pair(first)
        assertEquals("a second device pairs with the same code", 200, second.status)
        assertNotEquals(token, JSONObject(second.body).getString("token"))
        pairing.newCode()
        assertNotEquals("New code gives a new code", first, pairing.code)
        assertEquals("the old code no longer pairs", 403, pair(first).status)
        val auth = mapOf("Authorization" to "Bearer $token")
        assertEquals(200, call("GET", "/api/host", auth).status)
        assertTrue(JSONObject(call("GET", "/api/health", auth).body).getBoolean("paired"))
        val run = call("POST", "/api/run", auth, """{"actions":[{"id":7,"kind":"reach"}]}""")
        assertEquals(200, run.status)
        assertEquals(7, JSONObject(run.body.trim()).getInt("id"))
        pairing.forgetAll()
        assertEquals("forgotten devices must pair again", 401, call("GET", "/api/host", auth).status)
    }

    @Test fun wrongCodesChangeTheCodeAndPairingWaits() {
        val first = pairing.code
        val wrong = if (first == "123456") "654321" else "123456"
        repeat(Pairing.MAX_TRIES) { assertEquals(403, pair(wrong).status) }
        assertNotEquals(first, pairing.code)
        assertEquals("pairing waits after too many wrong codes", 429, pair(pairing.code).status)
        now += Pairing.LOCK_MS + 1
        assertEquals(200, pair(pairing.code).status)
    }

    /** Phone 2 polls health every few seconds while a long scan streams: health must stay quick. */
    @Test fun healthStaysQuickDuringALongScan() {
        val token = JSONObject(pair(pairing.code).body).getString("token")
        val slow = object : AgentHandler {
            override fun hostInfo() = JSONObject()
            override fun run(actions: JSONArray, onResult: (JSONObject) -> Unit) {
                Thread { for (i in 0 until actions.length()) { Thread.sleep(40); onResult(JSONObject().put("id", i).put("ok", true)) } }.start()
            }
            override fun cancel(ids: JSONArray) {}
        }
        server.stop()
        val kmf = javax.net.ssl.KeyManagerFactory.getInstance(javax.net.ssl.KeyManagerFactory.getDefaultAlgorithm()).apply { init(made.keyStore(pw), pw) }
        val ssl = SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
        server = AgentServer(slow, "0.4.0", port = 0, lan = AgentServer.Lan(ssl, pairing))
        server.start()
        port = server.boundPort
        val auth = mapOf("Authorization" to "Bearer $token")
        val actions = JSONArray().apply { for (i in 0 until 150) put(JSONObject().put("id", i).put("kind", "reach")) }
        val scan = Thread { call("POST", "/api/run", auth, JSONObject().put("actions", actions).toString()) }.apply { start() }
        var worst = 0L
        repeat(12) {
            val t = System.nanoTime()
            val h = call("GET", "/api/health", auth)
            worst = maxOf(worst, (System.nanoTime() - t) / 1_000_000)
            assertTrue(JSONObject(h.body).getBoolean("paired"))
            Thread.sleep(400)
        }
        scan.join(20_000)
        assertTrue("health answered within 1.5 s during the scan (worst $worst ms)", worst < 1500)
    }

    @Test fun servesTheWebAppItself() {
        val r = call("GET", "/")
        assertEquals(200, r.status)
        assertTrue(r.headers["content-type"]!!.startsWith("text/html"))
        assertTrue(r.body.contains("Network Administrator"))
        assertTrue(call("GET", "/js/app.js").headers["content-type"]!!.startsWith("text/javascript"))
        assertEquals(404, call("GET", "/js/../../secret").status)
        assertEquals(404, call("GET", "/missing.js").status)
    }

    @Test fun thePagesOwnAddressIsAnAllowedOriginOthersAreNot() {
        assertEquals(200, call("GET", "/api/health", mapOf("Origin" to "https://127.0.0.1:$port")).status)
        assertEquals(403, call("GET", "/api/health", mapOf("Origin" to "https://evil.example")).status)
        val pre = call("OPTIONS", "/api/host", mapOf("Origin" to "https://jalam1001.github.io", "Access-Control-Request-Method" to "GET",
            "Access-Control-Request-Headers" to "authorization"))
        assertEquals(204, pre.status)
        assertTrue(pre.headers["access-control-allow-headers"]!!.contains("authorization"))
    }

    @Test fun aNameInsteadOfAnAddressIsRefused() {
        (trusting.socketFactory.createSocket("127.0.0.1", port) as SSLSocket).use { s ->
            s.outputStream.write("GET /api/health HTTP/1.1\r\nHost: evil.example:$port\r\n\r\n".toByteArray())
            s.outputStream.flush()
            val head = s.inputStream.readBytes().toString(Charsets.UTF_8).substringBefore("\r\n")
            assertTrue(head, head.contains(" 421 "))
        }
        assertTrue(AgentServer.lanHostAllowed("192.168.1.37:47124"))
        assertFalse(AgentServer.lanHostAllowed("router.example:47124"))
        assertNull(null)
        assertNotNull(made.cert)
    }
}
