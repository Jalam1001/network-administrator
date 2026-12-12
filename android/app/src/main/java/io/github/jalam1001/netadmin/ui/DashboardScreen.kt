package io.github.jalam1001.netadmin.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.jalam1001.netadmin.DashboardState
import io.github.jalam1001.netadmin.Tone

@Composable
fun StatusRow(label: String, value: String, tone: Tone = Tone.NEUTRAL, modifier: Modifier = Modifier) {
    val c = LocalAppColors.current
    Column(modifier.padding(vertical = 4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = c.muted)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Dot(tone)
            Spacer(Modifier.width(8.dp))
            Text(value, style = MaterialTheme.typography.bodyLarge, color = c.text)
        }
    }
}

@Composable
fun StatusCard(d: DashboardState, columns: Int) {
    val implemented = MODULES.count { it.implemented }
    val rows = listOf(
        Triple("App runtime", "Native Android (Kotlin, Jetpack Compose)", Tone.GOOD),
        Triple("Platform", d.platform, Tone.NEUTRAL),
        Triple("Connectivity (reported by device)", d.connectivity, if (d.online) Tone.GOOD else Tone.WARN),
        Triple("Network modules", "$implemented of ${MODULES.size} implemented", if (implemented > 0) Tone.GOOD else Tone.WARN),
        Triple("Network Discovery scanning", "Available (native)", Tone.GOOD),
    )
    AppCard(Modifier.testTag("status-card")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("System status", Modifier.weight(1f))
            Pill("Operational", Tone.GOOD)
        }
        Grid(rows, columns) { (label, value, tone) -> StatusRow(label, value, tone) }
    }
}

@Composable
fun ModuleCard(m: ModuleInfo, onOpen: () -> Unit) {
    val c = LocalAppColors.current
    Surface(
        onClick = onOpen,
        shape = CardShape,
        color = c.surface,
        border = BorderStroke(1.dp, c.border),
        modifier = Modifier.fillMaxWidth().testTag("module-${m.id}"),
    ) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
            ModuleIcon(m.id)
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(m.title, style = MaterialTheme.typography.titleSmall, color = c.text)
                Text(m.summary, style = MaterialTheme.typography.bodyMedium, color = c.muted)
            }
            Spacer(Modifier.width(8.dp))
            val ready = m.implemented
            Text(
                if (ready) "Available" else "Placeholder",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (ready) c.good else c.muted,
                modifier = Modifier.padding(start = 2.dp),
            )
        }
    }
}

@Composable
fun <T> Grid(items: List<T>, columns: Int, cell: @Composable (T) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        for (row in items.chunked(columns)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                for (item in row) Column(Modifier.weight(1f)) { cell(item) }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
fun DashboardScreen(d: DashboardState, columns: Int, appVersion: String, onOpen: (String) -> Unit) {
    val c = LocalAppColors.current
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        StatusCard(d, minOf(columns, 3))
        SectionTitle("Modules")
        Note("Version $appVersion is the native Android app. Network Discovery works; the other modules are " +
            "placeholders with no working network functions yet.")
        Grid(MODULES, columns) { m -> ModuleCard(m) { onOpen(m.id) } }
        Surface(shape = RoundedCornerShape(10.dp), color = c.accentSoft) {
            Text(
                "Network Discovery runs on this device. Other modules are placeholders and perform no network " +
                    "operations. Scan only networks you are authorized to administer.",
                style = MaterialTheme.typography.bodyMedium, color = c.text, modifier = Modifier.padding(12.dp),
            )
        }
    }
}

@Composable
fun ModuleScreen(m: ModuleInfo, appVersion: String, onBack: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        BackLink(onBack)
        AppCard(Modifier.testTag("module-page-${m.id}")) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ModuleIcon(m.id, big = true)
                Spacer(Modifier.width(14.dp))
                Column {
                    Text(m.title, style = MaterialTheme.typography.titleLarge)
                    Note(m.summary)
                }
            }
            Banner("Not implemented.", "This is a placeholder page in v$appVersion. Nothing on this page performs any network operation.")
            Text("Planned scope (subject to change)", style = MaterialTheme.typography.titleSmall)
            BulletList(m.planned)
            Note("This module will be built in a future release.")
        }
    }
}
