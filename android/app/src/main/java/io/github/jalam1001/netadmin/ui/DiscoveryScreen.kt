package io.github.jalam1001.netadmin.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.jalam1001.netadmin.DiscoveryUiState
import io.github.jalam1001.netadmin.ShownResults
import io.github.jalam1001.netadmin.Tone
import io.github.jalam1001.netadmin.discovery.DeviceInfo
import io.github.jalam1001.netadmin.discovery.RangeCheck
import io.github.jalam1001.netadmin.discovery.Reachability
import io.github.jalam1001.netadmin.discovery.ScanMode
import io.github.jalam1001.netadmin.discovery.ScanPhase
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/** What the screen can ask for. */
interface DiscoveryActions {
    fun setRange(text: String)
    fun setAuthorized(value: Boolean)
    fun start()
    fun stop()
    fun refresh()
    fun clearSaved()
}

fun phaseLabel(p: ScanPhase) = when (p) {
    ScanPhase.IDLE -> "Idle"
    ScanPhase.STARTING -> "Starting"
    ScanPhase.PROBING -> "Probing addresses"
    ScanPhase.NAMES -> "Looking up names (DNS, mDNS, NetBIOS)"
    ScanPhase.NEIGHBORS -> "Reading the neighbor table"
    ScanPhase.STOPPING -> "Stopping"
    ScanPhase.COMPLETE -> "Complete"
    ScanPhase.CANCELLED -> "Stopped"
    ScanPhase.FAILED -> "Failed"
}

fun fmtElapsed(ms: Long): String {
    val t = maxOf(0L, ms) / 1000.0
    val m = (t / 60).toInt()
    return String.format(Locale.ROOT, "%d:%04.1f", m, t - m * 60)
}

@Composable
fun DiscoveryScreen(s: DiscoveryUiState, a: DiscoveryActions, onBack: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        BackLink(onBack)
        AppCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ModuleIcon("discovery", big = true)
                Spacer(Modifier.width(14.dp))
                Column {
                    Text("Network Discovery", style = MaterialTheme.typography.titleLarge)
                    Note("Find devices on a local network you administer.")
                }
            }
            Pill("Native discovery available", Tone.GOOD)
            Note("Probes are sent from this phone or tablet with ICMP, TCP, mDNS and NetBIOS. No root needed.")
        }
        NetworkCard(s)
        ScanCard(s, a)
        ResultsCard(s, a)
    }
}

@Composable
private fun NetworkCard(s: DiscoveryUiState) {
    AppCard(Modifier.testTag("network-card")) {
        SectionTitle("This device's network")
        val n = s.network
        if (!s.networkLoaded) {
            Note("Reading network details…")
            return@AppCard
        }
        KeyValue("Interface", n?.interfaceName, mono = true)
        KeyValue("IPv4 address", n?.ipv4Text, mono = true)
        KeyValue("Subnet", n?.subnet, mono = true)
        KeyValue("Default gateway", n?.gatewayText, mono = true)
        KeyValue("Connection", n?.transport)
        KeyValue("DNS servers", n?.dns?.takeIf { it.isNotEmpty() }?.joinToString(", "), mono = true)
        n?.notes?.forEach { Note(it) }
        Note("Source: ${n?.source ?: "unknown"}")
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ScanCard(s: DiscoveryUiState, a: DiscoveryActions) {
    val c = LocalAppColors.current
    AppCard(Modifier.testTag("scan-card")) {
        SectionTitle("Scan")
        OutlinedTextField(
            value = s.rangeText,
            onValueChange = a::setRange,
            label = { Text("IP address range") },
            placeholder = { Text("192.168.1.0/24") },
            singleLine = true,
            enabled = !s.running,
            textStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 18.sp),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false,
                keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
            isError = s.rangeCheck is RangeCheck.Invalid,
            modifier = Modifier.fillMaxWidth().testTag("range-input"),
        )
        when (val r = s.rangeCheck) {
            RangeCheck.Empty -> Note("Enter a range to scan.")
            is RangeCheck.Ok -> Note(r.description, modifier = Modifier.testTag("range-check"))
            is RangeCheck.Invalid -> Note(r.message, Tone.BAD, Modifier.testTag("range-check"))
        }
        Row(
            Modifier
                .fillMaxWidth()
                .toggleable(value = s.authorized, enabled = !s.running, role = Role.Checkbox,
                    onValueChange = a::setAuthorized)
                .testTag("auth-checkbox"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = s.authorized, onCheckedChange = null, enabled = !s.running)
            Spacer(Modifier.width(8.dp))
            Text("I administer this network or have permission to scan it.", style = MaterialTheme.typography.bodyLarge)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = a::start, enabled = s.canStart, modifier = Modifier.testTag("start-scan")) { Text("Start Scan") }
            OutlinedButton(onClick = a::stop, enabled = s.canStop, modifier = Modifier.testTag("stop-scan")) { Text("Stop Scan") }
            OutlinedButton(onClick = a::refresh, enabled = s.canRefresh, modifier = Modifier.testTag("refresh")) { Text("Refresh") }
        }
        Note("Refresh re-reads the network details and re-checks every listed device.")
        s.message?.let {
            Text(it.text, style = MaterialTheme.typography.bodyLarge, color = if (it.tone == Tone.NEUTRAL) c.text else c.tone(it.tone),
                modifier = Modifier.testTag("scan-message").semantics { liveRegion = LiveRegionMode.Polite })
        }
        Progress(s)
    }
}

@Composable
private fun Progress(s: DiscoveryUiState) {
    val st = s.scan
    if (st.startedAt == 0L) return
    val c = LocalAppColors.current
    Column(Modifier.testTag("scan-progress"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        HorizontalDivider(color = c.border)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (st.mode == ScanMode.REFRESH) "Refresh: ${phaseLabel(st.phase)}" else phaseLabel(st.phase),
                style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f).testTag("scan-phase"))
            Text("${st.probed} / ${st.total} probed", style = MaterialTheme.typography.bodyMedium, color = c.muted)
        }
        LinearProgressIndicator(
            progress = { if (st.total == 0) 0f else st.probed.toFloat() / st.total },
            modifier = Modifier.fillMaxWidth(),
            color = c.accent,
            trackColor = c.accentSoft,
        )
        Row {
            Column(Modifier.weight(1f)) { KeyValue("Elapsed", fmtElapsed(st.elapsedMs)) }
            Column(Modifier.weight(1f)) { KeyValue("Devices found", st.found.toString()) }
        }
        KeyValue("Range", st.range, mono = true)
        st.error?.let { Note(it, Tone.BAD) }
    }
}

@Composable
private fun ResultsCard(s: DiscoveryUiState, a: DiscoveryActions) {
    AppCard(Modifier.testTag("results-card")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SectionTitle("Devices", Modifier.weight(1f))
            if (s.hasSaved) {
                TextButton(onClick = a::clearSaved, modifier = Modifier.testTag("clear-saved")) { Text("Clear saved results") }
            }
        }
        val r = s.results
        if (r == null) {
            Note("No results yet. Start a scan.")
            return@AppCard
        }
        r.savedAt?.let { Note(savedHeader(r, it), modifier = Modifier.testTag("saved-header")) }
        if (r.devices.isEmpty()) Note("No devices answered.")
        for (d in r.devices) DeviceCard(d)
        if (r.methods.isNotEmpty()) Methods(r.methods)
    }
}

private fun savedHeader(r: ShownResults, at: Long): String {
    val n = r.devices.size
    val time = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(at))
    return "Saved results from $time: $n device${if (n == 1) "" else "s"} in ${r.range ?: "unknown range"}" +
        (r.platform?.let { ", scanned by $it" } ?: "") +
        (if (r.phase == ScanPhase.CANCELLED) " (scan was stopped early)" else "") + "."
}

@Composable
private fun Methods(methods: List<String>) {
    var open by rememberSaveable { mutableStateOf(false) }
    TextButton(onClick = { open = !open }, modifier = Modifier.testTag("methods-toggle")) {
        Text(if (open) "Hide how these results were obtained" else "How these results were obtained")
    }
    if (open) BulletList(methods)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DeviceCard(d: DeviceInfo) {
    val c = LocalAppColors.current
    val (tone, label) = when (d.reachability) {
        Reachability.REACHABLE -> Tone.GOOD to "Reachable"
        Reachability.MDNS_ONLY -> Tone.WARN to "Seen via mDNS only"
        Reachability.NOT_RESPONDING -> Tone.BAD to "Not responding"
        null -> Tone.PENDING to "Unknown"
    }
    androidx.compose.material3.Surface(
        shape = CardShape,
        color = c.bg,
        border = androidx.compose.foundation.BorderStroke(1.dp, c.border),
        modifier = Modifier.fillMaxWidth().testTag("device-${d.ip}"),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(d.ip, style = MaterialTheme.typography.titleMedium, fontFamily = FontFamily.Monospace,
                    modifier = Modifier.weight(1f))
                Pill(label, tone)
            }
            val tags = listOfNotNull(if (d.isSelf) "This device" else null, if (d.isGateway) "Default gateway" else null)
            if (tags.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { tags.forEach { Tag(it) } }
            KeyValue("Hostname", d.hostname, source = d.hostnameSource)
            KeyValue("MAC address", d.mac, mono = true, source = d.macSource)
            KeyValue("Manufacturer", d.manufacturer)
            KeyValue("Response time", d.rttMs?.let { "$it ms" })
            KeyValue("Detected by", d.method)
            val other = d.names.drop(1).joinToString(", ") { "${it.name} (${it.source})" }
            if (other.isNotEmpty()) KeyValue("Other names", other)
            if (d.services.isNotEmpty()) KeyValue("mDNS services", d.services.joinToString(", "), mono = true)
            if (d.manufacturer == null && d.mac != null && d.manufacturerNote != null) Note(d.manufacturerNote)
        }
    }
}
