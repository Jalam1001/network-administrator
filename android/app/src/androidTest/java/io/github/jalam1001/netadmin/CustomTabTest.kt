package io.github.jalam1001.netadmin

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket

/**
 * The web app opened in a Chrome Custom Tab, the way the Claude app opens a
 * link: with the server off, tapping the page's Start the server button
 * (an intent:// link) must start the app's server, and the page must then
 * connect to it by itself. The page is this build's, served by CI on the
 * emulator's localhost:8080 (adb reverse); the test is skipped without it.
 */
@RunWith(AndroidJUnit4::class)
class CustomTabTest {
    private val tag = "NetAdminTest"
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val ctx = inst.targetContext

    private fun open(port: Int) = try { Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), 1000); true } } catch (_: IOException) { false }

    /** From the shell: the app itself is not allowed to look up other packages (package visibility). */
    private fun chromeVersion(): String? {
        val pfd = inst.uiAutomation.executeShellCommand("dumpsys package com.android.chrome")
        val text = android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd).bufferedReader().readText()
        return Regex("versionName=(\\S+)").find(text)?.groupValues?.get(1)
    }

    @Test
    fun startButtonInACustomTabStartsTheServerAndThePageConnects() {
        val chrome = chromeVersion()
        assumeTrue("Chrome is installed", chrome != null)
        assumeTrue("the page is served on localhost:8080", open(8080))
        if (Build.VERSION.SDK_INT >= 33) inst.uiAutomation.grantRuntimePermission(ctx.packageName, "android.permission.POST_NOTIFICATIONS")
        AgentService.stop(ctx)
        var t = System.currentTimeMillis()
        while (open(47123) && System.currentTimeMillis() - t < 5000) Thread.sleep(100)
        assertTrue("server is off before the test", !open(47123))

        val tab = CustomTabsIntent.Builder().build().intent.apply {
            data = Uri.parse("http://localhost:8080/#/m/discovery")
            setPackage("com.android.chrome")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(tab)
        Log.i(tag, "Custom Tab opened in Chrome $chrome")
        val dev = UiDevice.getInstance(inst)
        var tapped = false
        var reopened = false
        t = System.currentTimeMillis()
        while (!tapped && System.currentTimeMillis() - t < 45_000) {
            if (!reopened && System.currentTimeMillis() - t > 20_000) {
                // Chrome sometimes leaves a freshly opened tab out of the accessibility tree: open the page once more.
                reopened = true
                Log.i(tag, "Custom Tab: page not readable after 20 s, opening it once more")
                ctx.startActivity(tab)
            }
            // The page redraws while it loads, so a found element can go stale before the tap: look again.
            try {
                // Chrome's own screens that can cover the page on a fresh emulator: decline each.
                // A slow emulator can show "Pixel Launcher isn't responding" over everything: let it wait.
                if (dev.findObject(By.textContains("isn't responding")) != null) {
                    dev.findObject(By.text("Wait"))?.let { it.click(); Log.i(tag, "an app-not-responding box covered the screen: tapped Wait") }
                }
                for (w in listOf("No thanks", "Not now", "Don\u2019t allow", "Don't allow", "Got it", "No, thanks")) {
                    dev.findObject(By.text(w))?.let { it.click(); Log.i(tag, "declined a Chrome screen ($w)") }
                }
                val start = dev.findObject(By.text("Start the server"))
                if (start != null) {
                    start.click()
                    tapped = true
                } else Thread.sleep(500)
            } catch (e: StaleObjectException) {
                Thread.sleep(300)
            }
        }
        if (!tapped) {
            // Say what was on the screen instead, so a failure can be understood from the log.
            val seen = try { dev.findObjects(By.pkg(java.util.regex.Pattern.compile(".*"))).mapNotNull { o -> (o.text ?: o.contentDescription)?.takeIf { it.isNotBlank() } }.distinct().take(40) } catch (e: Exception) { listOf("($e)") }
            Log.i(tag, "Custom Tab: on screen instead: " + seen.joinToString(" | ") + "; package " + dev.currentPackageName)
        }
        assertTrue("the page shows Start the server", tapped)
        t = System.currentTimeMillis()
        while (!open(47123) && System.currentTimeMillis() - t < 20_000) Thread.sleep(200)
        val startMs = System.currentTimeMillis() - t
        assertTrue("Start the server in the Custom Tab started the server", open(47123))
        Log.i(tag, "Custom Tab: Start the server started the server in $startMs ms")
        var connected = false
        t = System.currentTimeMillis()
        while (!connected && System.currentTimeMillis() - t < 40_000) {
            if (dev.findObject(By.textContains("isn't responding")) != null) {
                dev.findObject(By.text("Wait"))?.let { it.click(); Log.i(tag, "an app-not-responding box covered the screen: tapped Wait") }
            }
            connected = dev.hasObject(By.textContains("wlan0")) || dev.hasObject(By.textContains("eth0"))
            if (!connected) Thread.sleep(500)
        }
        Log.i(tag, "Custom Tab: page connected to the server by itself: $connected")
        if (!connected) {
            val seen = try { dev.findObjects(By.pkg(java.util.regex.Pattern.compile(".*"))).mapNotNull { o -> (o.text ?: o.contentDescription)?.takeIf { it.isNotBlank() } }.distinct().take(40) } catch (e: Exception) { listOf("($e)") }
            Log.i(tag, "Custom Tab: on screen instead: " + seen.joinToString(" | ") + "; package " + dev.currentPackageName)
        }
        assertTrue("the page in the Custom Tab connects to the server by itself", connected)
        AgentService.stop(ctx)
        dev.pressBack()
    }
}
