package io.github.jalam1001.netadmin.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.jalam1001.netadmin.DashboardState
import io.github.jalam1001.netadmin.DiscoveryUiState

/**
 * The whole app: a header with the name and version, then the dashboard or
 * one module page. On wide screens (840 dp and up) a side list of modules
 * stays visible, as the v0.2 dashboard did on large tablets and desktops.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun NetAdminApp(
    appVersion: String,
    dashboard: DashboardState,
    discovery: DiscoveryUiState,
    actions: DiscoveryActions,
) {
    var route by rememberSaveable { mutableStateOf("") }
    BackHandler(enabled = route.isNotEmpty()) { route = "" }
    val c = LocalAppColors.current
    val scroll = rememberScrollState()
    // Start each newly opened page at the top, but keep the position when the
    // activity is recreated (rotation, dark mode change).
    var shownRoute by rememberSaveable { mutableStateOf(route) }
    LaunchedEffect(route) {
        if (route != shownRoute) {
            scroll.scrollTo(0)
            shownRoute = route
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            // Expose test tags as view ids so CI can drive the release APK with adb and uiautomator.
            .semantics { testTagsAsResourceId = true }
            .background(c.bg)
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Header(appVersion) { route = "" }
        HorizontalDivider(color = c.border)
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val wide = maxWidth >= 840.dp
            // Two columns from tablet width up; the side list takes the room a third would need.
            val columns = if (maxWidth >= 600.dp) 2 else 1
            Row(Modifier.fillMaxSize()) {
                if (wide) {
                    SideNav(route) { route = it }
                    VerticalDivider(color = c.border)
                }
                Column(
                    Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .verticalScroll(scroll)
                        .padding(16.dp)
                        .testTag("content"),
                ) {
                    val module = MODULES.firstOrNull { it.id == route }
                    when {
                        module == null -> DashboardScreen(dashboard, columns, appVersion) { route = it }
                        module.id == "discovery" -> DiscoveryScreen(discovery, actions) { route = "" }
                        else -> ModuleScreen(module, appVersion) { route = "" }
                    }
                    Spacer(Modifier.size(24.dp))
                }
            }
        }
    }
}

@Composable
private fun Header(appVersion: String, onHome: () -> Unit) {
    val c = LocalAppColors.current
    Surface(onClick = onHome, color = c.surface, modifier = Modifier.fillMaxWidth().testTag("header")) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Surface(shape = RoundedCornerShape(10.dp), color = c.accentSoft) {
                Icon(AppIcons.brand, contentDescription = null, tint = c.accent, modifier = Modifier.padding(6.dp).size(28.dp))
            }
            Spacer(Modifier.width(12.dp))
            Column {
                Text("Network Administrator", style = MaterialTheme.typography.titleMedium, color = c.text)
                Text("v$appVersion", style = MaterialTheme.typography.labelMedium, color = c.muted,
                    modifier = Modifier.testTag("app-version"))
            }
        }
    }
}

@Composable
private fun SideNav(route: String, onSelect: (String) -> Unit) {
    val c = LocalAppColors.current
    Column(
        Modifier
            .width(280.dp)
            .fillMaxHeight()
            .background(c.surface)
            .verticalScroll(rememberScrollState())
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        NavItem("Dashboard", AppIcons.home, route.isEmpty()) { onSelect("") }
        for (m in MODULES) NavItem(m.title, AppIcons.forModule(m.id), route == m.id) { onSelect(m.id) }
    }
}

@Composable
private fun NavItem(title: String, icon: ImageVector, active: Boolean, onClick: () -> Unit) {
    val c = LocalAppColors.current
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(10.dp),
        color = if (active) c.accentSoft else c.surface,
        modifier = Modifier.fillMaxWidth().semantics { selected = active },
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = c.accent, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(10.dp))
            Text(title, style = MaterialTheme.typography.bodyLarge, color = c.text,
                fontWeight = if (active) FontWeight.Bold else FontWeight.Normal)
        }
    }
}
