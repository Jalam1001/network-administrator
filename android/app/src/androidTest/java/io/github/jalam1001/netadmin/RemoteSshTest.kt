package io.github.jalam1001.netadmin

import android.os.Build
import android.util.Log
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONTokener
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Remote Administration (v0.8.0) through the app's own screen and its Android
 * host (JSch, the Keystore vault), against the CI runner's throwaway SSH server
 * (scripts/ssh-fixture.sh) at the address in the "remote" instrumentation
 * argument (10.0.2.2:2222 on the emulator). Skipped without it, so it never
 * connects anywhere else.
 */
@RunWith(AndroidJUnit4::class)
class RemoteSshTest {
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
            Thread.sleep(250)
        }
        fail("timed out waiting for $what; last: $last; page: " + js("return document.querySelector('main')?.innerText.slice(0, 400)"))
        return last
    }

    private fun click(id: String) = js("const b = document.getElementById('$id'); if (!b) return {error: 'no $id'}; b.click(); return true")

    private fun fill(id: String, value: String) = js("const i = document.getElementById('$id'); i.value = ${JSONTokenerQuote(value)}; i.dispatchEvent(new Event('input', {bubbles: true})); i.dispatchEvent(new Event('change', {bubbles: true})); return true")

    @Suppress("FunctionName")
    private fun JSONTokenerQuote(s: String) = org.json.JSONObject.quote(s)

    private fun shell(cmd: String): String {
        val pfd = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(cmd)
        return android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).use { String(it.readBytes()) }
    }

    /** A picture of the screen for the website and the report, saved where adb can fetch it. */
    private fun screenshot(name: String) {
        val pfd = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("screencap -p /data/local/tmp/$name")
        android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).use { it.readBytes() }
    }

    @Test
    fun sshThroughTheScreen() {
        val target = InstrumentationRegistry.getArguments().getString("remote")
        assumeTrue("no test SSH server given (instrumentation argument remote)", !target.isNullOrBlank())
        val (host, port) = target!!.split(":").let { it[0] to it[1] }
        InstrumentationRegistry.getInstrumentation().targetContext.let { ctx ->
            java.io.File(ctx.applicationInfo.dataDir, "app_webview").deleteRecursively()
        }
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor("the app to start", 20000, "return document.documentElement.dataset.ready === '1' || null")
        js("location.hash = '#/m/remote'; return true")
        waitFor("the hosts list", 10000, "return !!document.getElementById('rm-add') || null")

        // A public address is refused before anything is sent.
        click("rm-add")
        waitFor("the host form", 5000, "return !!document.getElementById('fm-address') || null")

        // Typing with the keyboard open, with the phone server running (Javed, 31 Dec: "The keyboard
        // comes up but goes out again"). The keyboard makes the WebView shorter; real key events go to
        // each box in turn, and each must keep the focus and what was typed.
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        if (Build.VERSION.SDK_INT >= 33) InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(ctx.packageName, "android.permission.POST_NOTIFICATIONS")
        AgentService.start(ctx)
        val tall = IntArray(1)
        for (id in listOf("fm-name", "fm-address", "fm-port", "fm-user")) {
            scenario.onActivity { a -> a.webView.requestFocus() }  // key events go to the focused view
            js("const i = document.getElementById('$id'); i.focus(); i.value = ''; i.dispatchEvent(new Event('input', {bubbles: true})); return true")
            val before = js("return {active: document.activeElement?.id, renders: window.__netadmin.remoteRenders, w: innerWidth, h: innerHeight}")
            scenario.onActivity { a -> if (tall[0] == 0) tall[0] = a.webView.height; a.webView.layoutParams = a.webView.layoutParams.apply { height = tall[0] * 55 / 100 } }
            Thread.sleep(600)
            Log.i("NetAdminTest", "Remote: $id before the keyboard: $before; with it: " + js("return {active: document.activeElement?.id, renders: window.__netadmin.remoteRenders, w: innerWidth, h: innerHeight}"))
            // The first key events after the WebView takes the focus can arrive before its text input is
            // ready and be dropped by the emulator (seen once on API 35, 1 Jan). So wait for the text; if
            // the box still has the focus but got nothing, send the keys once more. Losing the focus, the
            // real bug, still fails.
            val read = "return {active: document.activeElement?.id, value: document.getElementById('$id').value}"
            var r = ""
            for (attempt in 1..2) {
                // Key events go to the window that has the focus. The phone server's notification can
                // briefly take it (heads-up on Android 15), so wait until the app's window and the WebView
                // have it, and log where the focus was.
                val focus = BooleanArray(2)
                val fUntil = System.currentTimeMillis() + 5000
                do {
                    scenario.onActivity { a -> focus[0] = a.hasWindowFocus(); focus[1] = a.webView.hasFocus(); if (!focus[1]) a.webView.requestFocus() }
                    if (focus[0] && focus[1]) break
                    // Something else has the focus: an emulator's "isn't responding" box (seen on the CI
                    // emulators) or the notification shade. Tap Wait, or close the shade.
                    val dev = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
                    dev.findObject(By.text("Wait"))?.let { it.click(); Log.i("NetAdminTest", "Remote: an app-not-responding box had the focus: tapped Wait") }
                    InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand("cmd statusbar collapse").close()
                    Thread.sleep(250)
                } while (System.currentTimeMillis() < fUntil)
                val who = if (focus[0]) "" else ", focused window: " + shell("dumpsys window").lineSequence().firstOrNull { it.contains("mCurrentFocus") }?.trim()
                Log.i("NetAdminTest", "Remote: $id try $attempt, window focus ${focus[0]}, WebView focus ${focus[1]}$who")
                InstrumentationRegistry.getInstrumentation().sendStringSync("42")
                val until = System.currentTimeMillis() + 2000
                do { Thread.sleep(200); r = js(read) } while (!r.contains("42") && r.contains("\"active\":\"$id\"") && System.currentTimeMillis() < until)
                if (r.contains("42") || !r.contains("\"active\":\"$id\"")) break
                Log.i("NetAdminTest", "Remote: keys into $id did not arrive on try $attempt, focus kept: $r")
            }
            scenario.onActivity { a -> a.webView.layoutParams = a.webView.layoutParams.apply { height = android.view.ViewGroup.LayoutParams.MATCH_PARENT } }
            Thread.sleep(600)
            Log.i("NetAdminTest", "Remote: typed into $id with the keyboard open: $r")
            assertTrue("$id keeps the focus and the typing while the keyboard is open ($r)", r.contains("\"active\":\"$id\"") && r.contains("42"))
        }
        AgentService.stop(ctx)
        fill("fm-name", "Test server"); fill("fm-address", "8.8.8.8"); fill("fm-user", "netadmin-test")
        click("fm-save")
        waitFor("the address refused", 5000, "return document.getElementById('fm-address')?.getAttribute('aria-invalid') === 'true' || null")

        fill("fm-address", host); fill("fm-port", port)
        click("fm-save")
        waitFor("the host saved", 10000, "return !!document.getElementById('rm-connect') || null")

        // First connection: the key's fingerprint, then the password.
        click("rm-connect")
        val fp = waitFor("the trust dialog", 30000, "const d = document.getElementById('trust-dialog'); return d ? d.innerText : null")
        Log.i("NetAdminTest", "Remote: first connection shows " + fp.replace("\n", " ").take(200))
        assertTrue("fingerprint shown", fp.contains("SHA256:"))
        click("tr-ok")
        waitFor("the password dialog", 30000, "return !!document.getElementById('pw-pass') || null")
        fill("pw-pass", "wrong-password"); click("pw-ok")
        waitFor("the wrong password asked again", 30000, "return !!document.querySelector('#password-dialog .bad') || null")
        fill("pw-pass", "fixture-Pass-2026"); click("pw-ok")
        waitFor("the terminal connected", 40000, "return document.getElementById('rm-state')?.textContent === 'Connected' || null")

        // The terminal: typed text goes to the host, the host's answer is drawn by the core.
        Thread.sleep(1500)
        js("""const i = document.getElementById('rm-input'); i.focus(); i.value = 'echo emulator-$((40+2))'; i.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText'}));
            i.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true})); return true""")
        val screen = waitFor("the command's answer", 30000, "const t = document.getElementById('rm-screen')?.textContent ?? ''; return /^emulator-42\\s*$/m.test(t) ? t.slice(-200) : null")
        Log.i("NetAdminTest", "Remote: terminal ran a command: " + screen.replace("\n", " | ").takeLast(160))
        js("document.activeElement?.blur(); return true")
        Thread.sleep(500)
        screenshot("13-remote-terminal.png")

        // System information from the host's own commands.
        click("tab-system")
        val sys = waitFor("the System tab", 40000, "const s = document.getElementById('rm-system'); return s && s.querySelector('dl') ? s.innerText : null")
        Log.i("NetAdminTest", "Remote: System tab: " + sys.replace("\n", " ").take(200))
        assertTrue("operating system shown", sys.contains("Operating system"))
        screenshot("14-remote-system.png")

        // The password was used once and kept nowhere in the page.
        val stored = js("return JSON.stringify({...localStorage}).includes('fixture-Pass-2026')")
        assertTrue("no password in the page's storage", stored == "false")
        click("tab-terminal")
        waitFor("the terminal tab", 5000, "return !!document.getElementById('rm-disconnect') || null")
        click("rm-disconnect")
        waitFor("disconnected", 10000, "return document.getElementById('rm-state')?.textContent === 'Not connected' || null")
        Log.i("NetAdminTest", "Remote Administration through the screen: PASS")
    }
}
