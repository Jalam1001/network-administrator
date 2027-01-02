package io.github.jalam1001.netadmin

import android.Manifest
import android.app.NotificationManager
import android.os.Build
import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Service Monitoring (v0.9.0) on a device: the monitoring service checks with
 * no screen open, keeps the checks, posts the alerts, and the app's screen
 * shows what it found. Checks go to test servers on this device's loopback.
 */
@RunWith(AndroidJUnit4::class)
class MonitorDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val ctx = inst.targetContext
    private val web = ArrayList<ServerSocket>()

    private fun shell(cmd: String): String = inst.uiAutomation.executeShellCommand(cmd).use { pfd ->
        android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).bufferedReader().readText()
    }

    @Before fun clean() {
        MonitorService.stop(ctx)
        Thread.sleep(500)
        // Start from an empty list of services.
        MonitorService.handle(ctx, JSONObject().put("op", "state")).optJSONArray("services")?.let { a ->
            for (i in 0 until a.length()) MonitorService.handle(ctx, JSONObject().put("op", "delete").put("id", a.getJSONObject(i).getString("id")))
        }
        if (Build.VERSION.SDK_INT >= 33) inst.uiAutomation.grantRuntimePermission(ctx.packageName, Manifest.permission.POST_NOTIFICATIONS)
        ctx.getSystemService(NotificationManager::class.java).cancelAll()
    }

    @After fun down() {
        MonitorService.stop(ctx)
        for (s in web) try { s.close() } catch (_: Exception) {}
    }

    /** A web server on loopback that answers every request with [status]. */
    /** A picture of the screen for the website and the report, saved where adb can fetch it. */
    private fun screenshot(name: String) {
        shell("screencap -p /data/local/tmp/$name")
    }

    private fun webServer(status: () -> String): ServerSocket {
        val ss = ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))
        web += ss
        thread(isDaemon = true) {
            while (!ss.isClosed) {
                val s = try { ss.accept() } catch (_: Exception) { break }
                thread(isDaemon = true) {
                    try { s.use { it.getInputStream().read(ByteArray(2048)); it.getOutputStream().write("HTTP/1.1 ${status()}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()) } } catch (_: Exception) {}
                }
            }
        }
        return ss
    }

    /** What the WASM core's svc.plan gives for these services (svc.rs; the screen test below uses the core itself). */
    private fun httpService(id: String, port: Int, interval: Int = 5) = JSONObject().put("op", "save")
        .put("service", JSONObject().put("id", id).put("name", "Test web $id").put("kind", "http").put("address", "127.0.0.1").put("port", port).put("path", "/")
            .put("intervalMin", interval).put("timeoutS", 2).put("downAfter", 1).put("notify", "both"))
        .put("plan", JSONObject()
            .put("action", JSONObject().put("kind", "svc").put("ip", "127.0.0.1").put("port", port).put("proto", "http").put("tls", false).put("readBytes", 512).put("timeoutMs", 2000)
                .put("send", Base64.getEncoder().encodeToString("GET / HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nConnection: close\r\n\r\n".toByteArray())))
            .put("expect", JSONObject().put("type", "http").put("below", 500)))
        .put("target", "http://127.0.0.1:$port/")

    private fun tcpService(id: String, port: Int) = JSONObject().put("op", "save")
        .put("service", JSONObject().put("id", id).put("name", "Closed $id").put("kind", "tcp").put("address", "127.0.0.1").put("port", port)
            .put("intervalMin", 5).put("timeoutS", 2).put("downAfter", 1).put("notify", "both"))
        .put("plan", JSONObject().put("action", JSONObject().put("kind", "svc").put("ip", "127.0.0.1").put("port", port).put("proto", "tcp").put("readBytes", 0).put("timeoutMs", 2000))
            .put("expect", JSONObject().put("type", "connect")))
        .put("target", "127.0.0.1:$port")

    private fun checks(id: String): JSONArray = MonitorService.handle(ctx, JSONObject().put("op", "state")).getJSONObject("checks").optJSONArray(id) ?: JSONArray()

    private fun waitUntil(what: String, ms: Long, f: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { if (f()) return; Thread.sleep(300) }
        fail("timed out: $what")
    }

    private fun alerts(): List<String> = ctx.getSystemService(NotificationManager::class.java).activeNotifications
        .mapNotNull { it.notification.extras.getCharSequence("android.title")?.toString() }

    @Test
    fun checksInTheBackgroundAndAlerts() {
        var status = "200 OK"
        val ws = webServer { status }
        val closed = ServerSocket(0).use { it.localPort }
        // Started from the app (Android lets a foreground service start only from an app on screen), then the app is closed.
        val app = ActivityScenario.launch(MainActivity::class.java)
        app.onActivity { MonitorService.start(it) }
        app.close()
        waitUntil("monitoring running", 10_000) { MonitorService.isRunning }
        // Services added while it runs are checked at once.
        assertTrue(MonitorService.handle(ctx, httpService("w", ws.localPort)).getBoolean("ok"))
        assertTrue(MonitorService.handle(ctx, tcpService("c", closed)).getBoolean("ok"))
        waitUntil("first round, with the app closed", 20_000) { checks("w").length() >= 1 && checks("c").length() >= 1 }
        assertTrue(MonitorService.isRunning)
        val w = checks("w").getJSONObject(0)
        val c = checks("c").getJSONObject(0)
        Log.i("NetAdminTest", "monitor first round: web $w, closed port $c")
        assertEquals("answered", w.getString("code"))
        assertEquals(200, w.getInt("n"))
        assertEquals("refused", c.getString("code"))
        waitUntil("the down alert for the closed port", 10_000) { alerts().any { it == "Closed c is down" } }
        assertTrue("ongoing notification", alerts().any { it.startsWith("Monitoring 2 services, 1 down") })
        // The web server starts failing: down, then back up, each with its alert.
        status = "503 Service Unavailable"
        MonitorService.handle(ctx, JSONObject().put("op", "checkNow").put("ids", JSONArray().put("w")))
        waitUntil("503 recorded", 10_000) { checks("w").length() >= 2 }
        assertEquals("http-error", checks("w").getJSONObject(1).getString("code"))
        waitUntil("the down alert", 10_000) { alerts().any { it == "Test web w is down" } }
        // Android drops notification updates posted faster than a few a second (a real
        // service is checked minutes apart), so the test waits before the next check.
        Thread.sleep(1500)
        status = "200 OK"
        MonitorService.handle(ctx, JSONObject().put("op", "checkNow").put("ids", JSONArray().put("w")))
        waitUntil("the back-up alert", 10_000) { alerts().any { it == "Test web w is back up" } }
        // Kept in the app's private storage, so the next start has them.
        assertTrue(File(ctx.filesDir, "monitor.json").readText().contains("\"w\""))
        // Pause: no checks for that service.
        MonitorService.handle(ctx, JSONObject().put("op", "pause").put("id", "c").put("paused", true))
        val n = checks("c").length()
        MonitorService.handle(ctx, JSONObject().put("op", "checkNow").put("ids", JSONArray()))
        Thread.sleep(2000)
        assertEquals(n, checks("c").length())
        // Stop: the service ends, the ongoing notification goes.
        MonitorService.stop(ctx)
        waitUntil("monitoring stops", 10_000) { !MonitorService.isRunning }
        waitUntil("ongoing notification removed", 5_000) { alerts().none { it.startsWith("Monitoring ") } }
        Log.i("NetAdminTest", "monitor: background checks, alerts, pause and stop PASS")
    }

    @Test
    fun aPublicAddressIsRefusedByTheApp() {
        val r = MonitorService.handle(ctx, httpService("p", 80).apply {
            getJSONObject("service").put("address", "8.8.8.8")
            getJSONObject("plan").getJSONObject("action").put("ip", "8.8.8.8")
        })
        assertEquals("not_local", r.getString("error"))
    }

    // ------------------------------------------------------------- the screen, with the WASM core

    private lateinit var scenario: ActivityScenario<MainActivity>

    private fun js(code: String): String {
        val latch = CountDownLatch(1)
        var out = "null"
        scenario.onActivity { a -> a.webView.evaluateJavascript("(function(){try{return JSON.stringify((function(){$code})())}catch(e){return JSON.stringify({error:String(e)})}})()") { r -> out = r; latch.countDown() } }
        latch.await(10, TimeUnit.SECONDS)
        val text = JSONTokener(out).nextValue()
        return if (text is String) text else "null"
    }

    private fun waitFor(what: String, timeoutMs: Long, code: String): String {
        val end = System.currentTimeMillis() + timeoutMs
        var last = ""
        while (System.currentTimeMillis() < end) {
            last = js(code)
            if (last != "null" && last != "false" && !last.contains("\"error\"")) return last
            Thread.sleep(300)
        }
        fail("timed out waiting for $what; last: $last")
        return last
    }

    @Test
    fun theScreenAddsServicesThroughTheCoreAndShowsTheirChecks() {
        val ws = webServer { "200 OK" }
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("page ready", 30_000, "return document.documentElement.dataset.ready === '1' && !!window.__netadmin.core")
        // The page's own path: the core checks and plans the service, the host saves it.
        js("""
            const a = window.__netadmin;
            const v = a.core.call('svc.validate', {service: {name: 'Phone web', kind: 'http', address: '127.0.0.1', port: ${ws.localPort}, path: '/', intervalMin: 5, timeoutS: 2, downAfter: 2, notify: 'both'}});
            const plan = a.core.call('svc.plan', {service: v.service});
            window.__t = null;
            a.host.monitor.call({op: 'save', service: v.service, plan, target: 'http://127.0.0.1:${ws.localPort}/'}).then((r) => { window.__t = r; });
            return v.ok;
        """)
        waitFor("saved", 10_000, "return window.__t && window.__t.ok")
        js("location.hash = '#/m/services'; return true")
        // Checked once at once, with monitoring still stopped.
        waitFor("the service on the screen, checked", 20_000, "const r = document.querySelector('.sv-row'); return !!r && r.querySelector('.badge').textContent === 'Up'")
        val row = js("return document.querySelector('.sv-row').textContent")
        Log.i("NetAdminTest", "services screen row: $row")
        assertTrue(row, row.contains("Phone web") && row.contains("127.0.0.1:${ws.localPort}"))
        val saved = MonitorService.handle(ctx, JSONObject().put("op", "state")).getJSONArray("services").getJSONObject(0)
        assertTrue("the app gave the new service an id: $saved", !saved.isNull("id") && saved.getString("id").startsWith("s"))
        // Start monitoring from the screen (the notification permission was granted above).
        js("document.getElementById('sv-toggle').click(); return true")
        waitFor("monitoring running", 15_000, "return document.getElementById('sv-running')?.textContent === 'Running'")
        try {
            waitFor("the service checked", 20_000, "const r = document.querySelector('.sv-row'); return !!r && r.querySelector('.badge').textContent === 'Up'")
        } catch (e: AssertionError) {
            Log.i("NetAdminTest", "monitor state: " + MonitorService.handle(ctx, JSONObject().put("op", "state")))
            Log.i("NetAdminTest", "screen: " + js("return document.getElementById('sv-source')?.textContent + ' | ' + document.querySelector('.sv-row')?.textContent"))
            throw e
        }
        assertTrue(MonitorService.isRunning)
        screenshot("15-services-running.png")
        js("document.querySelector('.sv-row').click(); return true")
        waitFor("details", 10_000, "return document.getElementById('sv-last')?.textContent.includes('200 OK')")
        screenshot("16-services-detail.png")
        // Stop from the screen.
        js("document.getElementById('sv-back')?.click(); return true")
        waitFor("list again", 10_000, "return !!document.getElementById('sv-toggle')")
        js("document.getElementById('sv-toggle').click(); return true")
        waitFor("monitoring stopped", 15_000, "return document.getElementById('sv-running')?.textContent === 'Stopped'")
        scenario.close()
        Log.i("NetAdminTest", "monitor: screen add, show, start, stop PASS")
    }

    // ------------------------------------------------------------- Doze

    /**
     * How often checks run when Android puts the phone in Doze (deep idle),
     * with a 1-minute interval. Measured on the API 35 emulator only, where
     * the runner has the time; the numbers go into docs/SERVICES.md. An
     * emulator's CPU does not really sleep, so a phone can space checks out more.
     */
    @Test
    fun checksInDoze() {
        assumeTrue("measured on API 35 only", Build.VERSION.SDK_INT == 35)
        val ws = webServer { "200 OK" }
        MonitorService.handle(ctx, httpService("d", ws.localPort, interval = 1))
        val app = ActivityScenario.launch(MainActivity::class.java)
        app.onActivity { MonitorService.start(it) }
        app.close()
        waitUntil("first check", 20_000) { checks("d").length() >= 1 }
        shell("dumpsys battery unplug")
        shell("input keyevent KEYCODE_SLEEP")
        Thread.sleep(2000)
        val idle = shell("dumpsys deviceidle force-idle deep")
        val t0 = System.currentTimeMillis()
        val before = checks("d").length()
        Thread.sleep(10 * 60_000L)
        val state = shell("dumpsys deviceidle get deep")
        val after = checks("d")
        shell("dumpsys deviceidle unforce")
        shell("dumpsys battery reset")
        shell("input keyevent KEYCODE_WAKEUP")
        val times = (before until after.length()).map { after.getJSONObject(it).getLong("at") }
        val gaps = times.zipWithNext { a, b -> (b - a) / 1000 }
        Log.i("NetAdminTest", "DOZE: ${idle.trim()}; state at the end ${state.trim()}; ${times.size} checks in ${(System.currentTimeMillis() - t0) / 1000} s at a 1-minute interval; gaps in seconds $gaps")
        assertTrue("monitoring kept checking in Doze", times.isNotEmpty())
    }
}
