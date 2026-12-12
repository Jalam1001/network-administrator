package io.github.jalam1001.netadmin

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.jalam1001.netadmin.ui.MODULES
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The dashboard shows all nine modules and each one opens and returns. */
@RunWith(AndroidJUnit4::class)
class DashboardNavigationTest {
    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Test
    fun dashboardShowsStatusAndNineModules() {
        rule.onNodeWithTag("app-version", useUnmergedTree = true).assertTextEquals("v${BuildConfig.VERSION_NAME}")
        rule.onNodeWithTag("status-card").assertIsDisplayed()
        rule.onNodeWithText("1 of 9 implemented").assertIsDisplayed()
        rule.onNodeWithText("Available (native)").assertIsDisplayed()
        assertEquals(9, MODULES.size)
        for (m in MODULES) rule.onNodeWithTag("module-${m.id}").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun everyModuleOpensAndReturns() {
        MODULES.forEachIndexed { i, m ->
            rule.onNodeWithTag("module-${m.id}").performScrollTo().performClick()
            if (m.id == "discovery") {
                rule.onNodeWithText("This device's network").assertIsDisplayed()
            } else {
                rule.onNodeWithTag("module-page-${m.id}").assertIsDisplayed()
                rule.onNodeWithText("Not implemented.").assertIsDisplayed()
            }
            // Alternate between the on-screen back link and the system Back gesture.
            if (i % 2 == 0) {
                rule.onNodeWithTag("back-link").performScrollTo().performClick()
            } else {
                rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
            }
            rule.onNodeWithTag("status-card").assertIsDisplayed()
        }
    }

    @Test
    fun headerReturnsToDashboard() {
        rule.onNodeWithTag("module-vpn").performScrollTo().performClick()
        rule.onNodeWithTag("module-page-vpn").assertIsDisplayed()
        rule.onNodeWithTag("header").performClick()
        rule.onNodeWithTag("status-card").assertIsDisplayed()
    }
}
