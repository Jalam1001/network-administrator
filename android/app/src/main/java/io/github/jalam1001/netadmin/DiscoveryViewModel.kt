package io.github.jalam1001.netadmin

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.jalam1001.netadmin.data.ResultStore
import io.github.jalam1001.netadmin.data.SavedScan
import io.github.jalam1001.netadmin.discovery.DeviceInfo
import io.github.jalam1001.netadmin.discovery.DiscoveryEngine
import io.github.jalam1001.netadmin.discovery.Messages
import io.github.jalam1001.netadmin.discovery.NetworkInfo
import io.github.jalam1001.netadmin.discovery.RangeCheck
import io.github.jalam1001.netadmin.discovery.ScanMode
import io.github.jalam1001.netadmin.discovery.ScanPhase
import io.github.jalam1001.netadmin.discovery.ScanSnapshot
import io.github.jalam1001.netadmin.discovery.StartResult
import io.github.jalam1001.netadmin.discovery.mergeRefresh
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class Tone { NEUTRAL, GOOD, WARN, BAD, PENDING }

data class Message(val text: String, val tone: Tone = Tone.NEUTRAL)

/** The device list on screen: a live scan, or the result saved on this device. */
data class ShownResults(
    val devices: List<DeviceInfo>,
    val methods: List<String>,
    val range: String?,
    val platform: String?,
    val phase: ScanPhase,
    val found: Int,
    val savedAt: Long? = null,
)

data class DiscoveryUiState(
    val network: NetworkInfo? = null,
    val networkLoaded: Boolean = false,
    val rangeText: String = "",
    val rangeTouched: Boolean = false,
    val authorized: Boolean = false,
    val scan: ScanSnapshot = ScanSnapshot(),
    val results: ShownResults? = null,
    val hasSaved: Boolean = false,
    val message: Message? = null,
) {
    val rangeCheck: RangeCheck get() = RangeCheck.of(rangeText)
    val running: Boolean get() = scan.running
    val canStart: Boolean get() = !running && authorized && rangeCheck is RangeCheck.Ok
    val canStop: Boolean get() = running
    val canRefresh: Boolean get() = !running && authorized
}

data class DashboardState(
    val online: Boolean = false,
    val connectivity: String = "Checking",
    val platform: String = "",
)

/**
 * Holds the discovery engine for the life of the app's task, so a scan keeps
 * running across rotation and navigation. All network and disk work runs on
 * background dispatchers; the screen only collects state.
 */
class DiscoveryViewModel(app: Application) : AndroidViewModel(app) {
    private val platform = AndroidPlatform(app)
    private val engine = DiscoveryEngine(platform)
    private val store = ResultStore(app)

    private val _ui = MutableStateFlow(DiscoveryUiState())
    val ui: StateFlow<DiscoveryUiState> = _ui.asStateFlow()

    private val _dashboard = MutableStateFlow(DashboardState(platform = platform.label()))
    val dashboard: StateFlow<DashboardState> = _dashboard.asStateFlow()

    /** Devices shown before a refresh, to keep their names and MACs. */
    private var mergeBase: List<DeviceInfo>? = null
    private var finishedScanId = 0

    private val cm = app.getSystemService(ConnectivityManager::class.java)
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = updateConnectivity()
        override fun onLost(network: Network) = updateConnectivity()
        override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = updateConnectivity()
    }

    init {
        updateConnectivity()
        try {
            cm?.registerDefaultNetworkCallback(callback)
        } catch (_: RuntimeException) {
            // Too many callbacks registered system-wide; the value read above stays.
        }
        viewModelScope.launch {
            val saved = withContext(Dispatchers.IO) { runCatching { store.load() }.getOrNull() }
            _ui.update { s ->
                if (s.results != null || s.running) s.copy(hasSaved = saved != null)
                else s.copy(results = saved?.toShown(), hasSaved = saved != null)
            }
        }
        viewModelScope.launch { engine.state.collect(::onEngineState) }
        loadNetwork()
    }

    private fun updateConnectivity() {
        val (online, text) = platform.connectivity()
        _dashboard.update { it.copy(online = online, connectivity = text) }
    }

    fun loadNetwork() {
        viewModelScope.launch {
            val n = withContext(Dispatchers.IO) { runCatching { engine.networkInfo() } }
            _ui.update { s ->
                n.fold(
                    onSuccess = { info ->
                        val range = if (!s.rangeTouched && info.suggestedRange != null) info.suggestedRange!! else s.rangeText
                        s.copy(network = info, networkLoaded = true, rangeText = range)
                    },
                    onFailure = { e ->
                        s.copy(network = null, networkLoaded = true,
                            message = Message("Could not read network details: ${e.message ?: e}", Tone.BAD))
                    },
                )
            }
        }
    }

    fun setRange(text: String) = _ui.update { it.copy(rangeText = text, rangeTouched = true) }

    fun setAuthorized(value: Boolean) = _ui.update { it.copy(authorized = value) }

    fun startScan() {
        val s = _ui.value
        if (!s.canStart) return
        mergeBase = null
        when (val r = engine.start(s.rangeText)) {
            is StartResult.Started -> _ui.update { it.copy(message = null) }
            is StartResult.Rejected -> _ui.update { it.copy(message = Message(Messages.forCode(r.code), Tone.BAD)) }
        }
    }

    fun stopScan() = engine.stop()

    /** Re-read the network details and re-check every listed device. */
    fun refresh() {
        if (!_ui.value.canRefresh) return
        _ui.update { it.copy(message = null) }
        loadNetwork()
        val devices = _ui.value.results?.devices.orEmpty()
        if (devices.isEmpty()) {
            _ui.update { it.copy(message = Message("Network details re-read. There are no listed devices to re-check.")) }
            return
        }
        mergeBase = devices
        val r = engine.refresh(devices.map { it.ip })
        if (r is StartResult.Rejected) {
            mergeBase = null
            _ui.update { it.copy(message = Message(Messages.forCode(r.code), Tone.BAD)) }
        }
    }

    fun clearSaved() {
        viewModelScope.launch {
            withContext(Dispatchers.IO) { runCatching { store.clear() } }
            _ui.update { s -> s.copy(hasSaved = false, results = if (s.running) s.results else null) }
        }
    }

    private fun onEngineState(st: ScanSnapshot) {
        if (st.scanId == 0) {
            _ui.update { it.copy(scan = st) }
            return
        }
        val base = mergeBase
        val devices = if (st.mode == ScanMode.REFRESH && base != null) mergeRefresh(base, st.devices) else st.devices
        val shown = ShownResults(devices, st.methods, st.range, st.platform, st.phase,
            found = if (st.mode == ScanMode.REFRESH && base != null) devices.count { it.reachability != io.github.jalam1001.netadmin.discovery.Reachability.NOT_RESPONDING } else st.found)
        _ui.update { it.copy(scan = st, results = shown) }
        if (!st.running && st.scanId != finishedScanId) {
            finishedScanId = st.scanId
            mergeBase = null
            onFinished(st, shown)
        }
    }

    private fun onFinished(st: ScanSnapshot, shown: ShownResults) {
        viewModelScope.launch {
            val saved = withContext(Dispatchers.IO) { runCatching { store.save(st, shown.devices) }.getOrNull() }
            val what = if (st.mode == ScanMode.REFRESH) "Refresh" else "Scan"
            val msg = when (st.phase) {
                ScanPhase.FAILED -> Message("$what failed: ${st.error ?: "unknown error"}", Tone.BAD)
                else -> {
                    val verb = if (st.phase == ScanPhase.CANCELLED) "stopped" else "complete"
                    val n = shown.found
                    Message("$what $verb: $n device${if (n == 1) "" else "s"}." +
                        if (saved != null) " Results saved on this device." else " Results could not be saved.",
                        if (st.phase == ScanPhase.CANCELLED) Tone.WARN else Tone.GOOD)
                }
            }
            _ui.update { s ->
                // A newer scan may have started meanwhile; only touch the list if not.
                val sameScan = s.scan.scanId == st.scanId
                s.copy(
                    message = if (sameScan) msg else s.message,
                    hasSaved = saved != null || s.hasSaved,
                    results = if (sameScan && saved != null) saved.toShown() else s.results,
                )
            }
        }
    }

    override fun onCleared() {
        try {
            cm?.unregisterNetworkCallback(callback)
        } catch (_: RuntimeException) {
        }
        engine.close()
        store.close()
    }
}

fun SavedScan.toShown() = ShownResults(devices, methods, range, platform, phase, found, savedAt)
