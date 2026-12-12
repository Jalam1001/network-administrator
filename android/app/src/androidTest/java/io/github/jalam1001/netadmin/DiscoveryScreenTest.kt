package io.github.jalam1001.netadmin

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Network Discovery screen on a real Android network stack (the
 * emulator's virtual network in CI): network details, range checks, the
 * authorization box, a full scan, Stop, Refresh and saved results, with the
 * rest of the app staying usable while a scan runs.
 */
@RunWith(AndroidJUnit4::class)
class DiscoveryScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Before
    fun openDiscovery() {
        rule.onNodeWithTag("module-discovery").performScrollTo().performClick()
        rule.waitUntil(10_000) { exists(hasText("Default gateway")) }
        // Start each test without saved results from an earlier test, using the app's own button.
        if (exists(hasTestTag("clear-saved"))) {
            tag("clear-saved").performScrollTo().performClick()
            rule.waitUntil(5_000) { exists(hasText("No results yet. Start a scan.")) }
        }
    }

    private fun exists(m: SemanticsMatcher) =
        rule.onAllNodes(m, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    private fun hasTestTagPrefix(p: String) = SemanticsMatcher("TestTag starts with $p") {
        it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(p) == true
    }

    private fun tag(t: String): SemanticsNodeInteraction = rule.onNodeWithTag(t, useUnmergedTree = true)

    private fun timed(label: String, limitMs: Long, block: () -> Unit) {
        val t0 = System.currentTimeMillis()
        block()
        val took = System.currentTimeMillis() - t0
        TestLog.write("ui timing", "$label took $took ms (limit $limitMs ms)")
        assertTrue("$label took $took ms", took < limitMs)
    }

    @Test
    fun networkDetailsAndRangeChecks() {
        rule.onNodeWithText("Interface").assertIsDisplayed()
        rule.onNodeWithText("IPv4 address").assertIsDisplayed()
        rule.onNodeWithText("Subnet").assertIsDisplayed()
        // The suggested range is filled in and checked.
        tag("range-check").performScrollTo()
        rule.waitUntil(5_000) { exists(hasTestTag("range-check") and hasText("addresses", substring = true)) }
        tag("start-scan").assertIsNotEnabled() // authorization box not ticked yet
        tag("auth-checkbox").performScrollTo().performClick()
        tag("start-scan").assertIsEnabled()
        tag("range-input").performTextReplacement("8.8.8.0/24")
        rule.waitUntil(5_000) { exists(hasText("Only private", substring = true)) }
        tag("start-scan").assertIsNotEnabled()
        tag("range-input").performTextReplacement("10.0.2.10-20")
        rule.waitUntil(5_000) { exists(hasText("11 addresses: 10.0.2.10 to 10.0.2.20")) }
        tag("start-scan").assertIsEnabled()
    }

    @Test
    fun scanCompletesAndAppStaysResponsive() {
        tag("auth-checkbox").performScrollTo().performClick()
        tag("start-scan").performScrollTo().performClick()
        rule.waitUntil(5_000) { exists(hasTestTag("scan-progress")) }
        tag("stop-scan").assertIsEnabled()

        // While the scan runs, leave the screen and come back. Each step must be quick.
        timed("back to dashboard during scan", 3_000) {
            rule.onNodeWithTag("back-link").performScrollTo().performClick()
            rule.onNodeWithTag("status-card").assertIsDisplayed()
        }
        timed("open a placeholder module during scan", 3_000) {
            rule.onNodeWithTag("module-topology").performScrollTo().performClick()
            rule.onNodeWithTag("module-page-topology").assertIsDisplayed()
            rule.onNodeWithTag("back-link").performScrollTo().performClick()
        }
        timed("reopen discovery during scan", 3_000) {
            rule.onNodeWithTag("module-discovery").performScrollTo().performClick()
            rule.onNodeWithText("This device's network").assertIsDisplayed()
        }

        rule.waitUntil(120_000) { exists(hasTestTag("scan-message") and hasText("Scan complete", substring = true)) }
        tag("scan-message").performScrollTo().assertIsDisplayed()
        rule.waitUntil(5_000) { exists(hasText("Results saved on this device.", substring = true)) }
        val listed = rule.onAllNodes(hasTestTagPrefix("device-"), useUnmergedTree = true).fetchSemanticsNodes()
        TestLog.write("ui scan", "devices listed: " + listed.map { it.config[SemanticsProperties.TestTag] })
        assertTrue("no device listed", listed.isNotEmpty())
        rule.onNodeWithTag("saved-header", useUnmergedTree = true).performScrollTo().assertIsDisplayed()
        tag("methods-toggle").performScrollTo().performClick()
        rule.waitUntil(5_000) { exists(hasText("Probe:", substring = true)) }

        // Refresh re-checks the listed devices and keeps the list.
        tag("refresh").performScrollTo().performClick()
        rule.waitUntil(60_000) { exists(hasTestTag("scan-message") and hasText("Refresh complete", substring = true)) }

        // Results survive the activity being recreated (rotation, dark mode change).
        rule.activityRule.scenario.recreate()
        rule.waitUntil(10_000) { exists(hasTestTag("saved-header")) }

        tag("clear-saved").performScrollTo().performClick()
        rule.waitUntil(5_000) { exists(hasText("No results yet. Start a scan.")) }
    }

    @Test
    fun stopEndsScanQuickly() {
        tag("auth-checkbox").performScrollTo().performClick()
        tag("start-scan").performScrollTo().performClick()
        rule.waitUntil(5_000) { exists(hasTestTag("scan-progress")) }
        Thread.sleep(1_000)
        timed("stop", 5_000) {
            tag("stop-scan").performScrollTo().performClick()
            rule.waitUntil(5_000) {
                exists(hasTestTag("scan-message") and (hasText("Scan stopped", substring = true) or hasText("Scan complete", substring = true)))
            }
        }
        tag("start-scan").assertIsEnabled()
    }
}
