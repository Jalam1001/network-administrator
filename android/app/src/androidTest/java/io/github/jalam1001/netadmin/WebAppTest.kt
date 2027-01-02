package io.github.jalam1001.netadmin

import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The shared web app inside the APK: the WASM core loads in the WebView, the
 * page talks to the Android host, and a scan runs through the screen.
 */
@RunWith(AndroidJUnit4::class)
class WebAppTest {
    private lateinit var scenario: ActivityScenario<MainActivity>

    @Before
    fun clearData() {
        // Start each test without saved results.
        InstrumentationRegistry.getInstrumentation().targetContext.let { ctx ->
            java.io.File(ctx.applicationInfo.dataDir, "app_webview").deleteRecursively()
        }
    }

    private fun js(code: String): String {
        val latch = CountDownLatch(1)
        var out = "null"
        scenario.onActivity { a -> a.webView.evaluateJavascript("(function(){try{return JSON.stringify((function(){$code})())}catch(e){return JSON.stringify({error:String(e)})}})()") { r -> out = r; latch.countDown() } }
        latch.await(10, TimeUnit.SECONDS)
        // evaluateJavascript returns a JSON string literal of our JSON text.
        val text = JSONTokener(out).nextValue()
        return if (text is String) text else "null"
    }

    private fun waitFor(what: String, timeoutMs: Long, code: String): String {
        val end = System.currentTimeMillis() + timeoutMs
        var last = ""
        while (System.currentTimeMillis() < end) {
            last = js(code)
            if (last != "null" && last != "false" && !last.contains("\"error\"")) return last
            Thread.sleep(250)
        }
        fail("timed out waiting for $what; last: $last")
        return last
    }

    @Test
    fun coreLoadsAndScanRunsThroughTheScreen() {
        val t0 = System.currentTimeMillis()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("the app to start", 20000, "return document.documentElement.dataset.ready === '1' || null")
        val startMs = System.currentTimeMillis() - t0
        val info = JSONObject(js("""const a = window.__netadmin; return {host: a.host.kind, core: a.core && a.core.info, test: a.selftest,
            loadMs: a.coreLoadMs, bytes: a.core && a.core.bytes, nets: a.info.networks.map(n => n.label)}"""))
        Log.i("NetAdminTest", "app started in $startMs ms: $info")
        assertEquals("android", info.getString("host"))
        assertEquals(BuildConfig.VERSION_NAME, info.getJSONObject("core").getString("version"))
        assertTrue(info.getJSONObject("core").getBoolean("topology"))
        assertTrue(info.getJSONObject("core").getBoolean("inventory"))
        assertTrue(info.getJSONObject("core").getBoolean("diagnostics"))
        assertEquals(info.getJSONObject("test").getInt("total"), info.getJSONObject("test").getInt("passed"))
        assertTrue(info.getJSONArray("nets").length() >= 1)

        // Dashboard: nine modules, Discovery, Topology, Inventory, Diagnostics, Remote Administration and Service Monitoring work, the other three are planned.
        val dash = JSONObject(js("return {cards: document.querySelectorAll('.module-card').length, planned: document.querySelectorAll('.module-card.planned').length}"))
        assertEquals(9, dash.getInt("cards"))
        assertEquals(3, dash.getInt("planned"))

        js("location.hash = '#/m/discovery'; return true")
        waitFor("the Discovery screen", 5000, "return !!document.getElementById('start-scan') || null")
        val range = js("return document.getElementById('range-input').value")
        Log.i("NetAdminTest", "default range $range")
        assertTrue(range.startsWith("\"10.0.2."))
        // Start stays disabled until the permission box is ticked.
        assertEquals("true", js("return document.getElementById('start-scan').disabled"))
        js("document.getElementById('auth-checkbox').click(); return true")
        assertEquals("false", js("return document.getElementById('start-scan').disabled"))
        val s0 = System.currentTimeMillis()
        js("document.getElementById('start-scan').click(); return true")
        val msg = waitFor("the scan to finish", 180000, "const t = document.getElementById('scan-message').textContent; return /complete|stopped/.test(t) ? t : null")
        val scanMs = System.currentTimeMillis() - s0
        val res = JSONObject(js("""return {devices: [...document.querySelectorAll('.device')].map(e => e.id), saved: !!localStorage.getItem('netadmin.v1.scans'),
            methods: window.__netadmin && Object.values(JSON.parse(localStorage.getItem('netadmin.v1.scans')))[0].methods}"""))
        Log.i("NetAdminTest", "scan finished in $scanMs ms: $msg $res")
        assertTrue(msg.contains("Scan complete"))
        assertTrue(res.getBoolean("saved"))
        val devices = res.getJSONArray("devices").toString()
        assertTrue("gateway not found: $devices", devices.contains("device-10.0.2.2"))
        assertTrue(res.getJSONArray("devices").length() >= 2)

        // Topology draws the saved scan: this device and the gateway, and the details of the gateway.
        js("location.hash = '#/m/topology'; return true")
        val nodes = waitFor("the Topology map", 10000, "const n = [...document.querySelectorAll('#map-view [data-node]')].map(e => e.dataset.node); return n.length ? JSON.stringify(n) : null")
        Log.i("NetAdminTest", "topology nodes $nodes")
        assertTrue("gateway not on the map: $nodes", nodes.contains("10.0.2.2"))
        js("[...document.querySelectorAll('#map-view [data-node]')].find(e => e.dataset.node.endsWith('/10.0.2.2')).dispatchEvent(new MouseEvent('click', {bubbles: true})); return true")
        val det = waitFor("the gateway's details", 5000, "const d = document.getElementById('details'); return d ? d.textContent : null")
        assertTrue(det.contains("10.0.2.2"))
        assertTrue(det.contains("Verified"))

        // Device Inventory has the scan: the gateway's record, inferred a Router, with the values tagged.
        js("location.hash = '#/m/inventory'; return true")
        val rows = waitFor("the Inventory list", 10000, "const r = [...document.querySelectorAll('.inv-row')].map(e => e.textContent); return r.length ? JSON.stringify(r) : null")
        Log.i("NetAdminTest", "inventory rows $rows")
        assertTrue("gateway not in the inventory: $rows", rows.contains("10.0.2.2"))
        val gw = js("const i = JSON.parse(localStorage.getItem('netadmin.v1.inventory')); const d = i.devices.find(x => x.ip === '10.0.2.2'); return d && d.kindAuto ? d.kindAuto.kind : 'none'").trim('"')
        assertEquals("Router", gw)
        js("[...document.querySelectorAll('.inv-row')].find(e => e.textContent.includes('10.0.2.2 ')).click(); return true")
        val rec = waitFor("the gateway's record", 5000, "const d = document.getElementById('details'); return d ? d.textContent : null")
        assertTrue(rec.contains("History"))
        assertTrue(rec.contains("Unavailable"))

        // Network Diagnostics from the gateway's record: Ping picked with the gateway, five probes through the app.
        js("document.getElementById('inv-diagnose').click(); return true")
        waitFor("Diagnostics with Ping picked", 10000, "const t = document.getElementById('dg-test-ping'); return t && t.getAttribute('aria-pressed') === 'true' && document.getElementById('dg-target') ? true : null")
        val tiles = JSONObject(js("""return {ping: document.getElementById('dg-test-ping').getAttribute('aria-pressed'), target: document.getElementById('dg-target').value,
            trace: document.getElementById('dg-test-trace').disabled, speed: document.getElementById('dg-test-speed').disabled}"""))
        Log.i("NetAdminTest", "diagnostics opened: $tiles")
        assertEquals("true", tiles.getString("ping"))
        assertEquals("gateway", tiles.getString("target"))
        assertTrue("no traceroute on Android", tiles.getBoolean("trace"))
        assertTrue("speed needs a second device", tiles.getBoolean("speed"))
        js("const c = document.getElementById('dg-count'); c.value = '5'; c.dispatchEvent(new Event('change', {bubbles: true})); return true")
        js("const a = document.getElementById('dg-auth'); if (!a.checked) a.click(); document.getElementById('dg-run').click(); return true")
        val ping = waitFor("the ping result", 30000, "const h = JSON.parse(localStorage.getItem('netadmin.v1.diagnostics') || '[]'); return h.length && !document.getElementById('dg-stop') ? h[0] : null")
        Log.i("NetAdminTest", "ping result $ping")
        val pr = JSONObject(ping)
        assertEquals("ping", pr.getString("test"))
        assertEquals("10.0.2.2", pr.getString("target"))
        assertEquals(5, pr.getJSONArray("samples").length())
        assertTrue(pr.getString("verdict") in listOf("pass", "partial", "fail"))
        // Quick check with its internet checks: gateway, the emulator's DNS server, then one connection to port 443.
        js("document.getElementById('dg-test-quick').click(); return true")
        js("document.getElementById('dg-run').click(); return true")
        val quick = waitFor("the quick check", 30000, "const h = JSON.parse(localStorage.getItem('netadmin.v1.diagnostics') || '[]'); return h.length > 1 && !document.getElementById('dg-stop') ? h[0] : null")
        Log.i("NetAdminTest", "quick check $quick")
        val q = JSONObject(quick)
        assertEquals("quick", q.getString("test"))
        val lines = q.getJSONArray("lines")
        val labels = (0 until lines.length()).map { lines.getJSONObject(it).getString("label") }
        assertTrue(labels.toString(), labels.containsAll(listOf("This device's network", "Gateway", "DNS server", "Internet")))
        scenario.close()
    }

    @Test
    fun stopEndsAScanQuickly() {
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("the app to start", 20000, "return document.documentElement.dataset.ready === '1' || null")
        js("location.hash = '#/m/discovery'; return true")
        waitFor("the Discovery screen", 5000, "return !!document.getElementById('start-scan') || null")
        js("document.getElementById('auth-checkbox').click(); document.getElementById('start-scan').click(); return true")
        Thread.sleep(1500)
        val t0 = System.currentTimeMillis()
        js("document.getElementById('stop-scan').click(); return true")
        val msg = waitFor("the stop", 5000, "const t = document.getElementById('scan-message').textContent; return /stopped/.test(t) ? t : null")
        val took = System.currentTimeMillis() - t0
        Log.i("NetAdminTest", "Stop ended the scan in $took ms: $msg")
        assertTrue("stop took $took ms", took < 3000)
        assertEquals("false", js("return document.getElementById('start-scan').disabled"))
        scenario.close()
    }
}
