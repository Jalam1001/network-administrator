package io.github.jalam1001.netadmin

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.github.jalam1001.netadmin.data.ResultStore
import io.github.jalam1001.netadmin.discovery.DeviceInfo
import io.github.jalam1001.netadmin.discovery.HostName
import io.github.jalam1001.netadmin.discovery.Reachability
import io.github.jalam1001.netadmin.discovery.ScanMode
import io.github.jalam1001.netadmin.discovery.ScanPhase
import io.github.jalam1001.netadmin.discovery.ScanSnapshot
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ResultStoreTest {
    private val ctx get() = InstrumentationRegistry.getInstrumentation().targetContext
    private lateinit var store: ResultStore

    @Before
    fun setUp() {
        ctx.deleteDatabase(ResultStore.DB_NAME)
        store = ResultStore(ctx)
    }

    @After
    fun tearDown() {
        store.close()
        ctx.deleteDatabase(ResultStore.DB_NAME)
    }

    @Test
    fun saveLoadClear() {
        assertNull(store.load())
        val printer = DeviceInfo("192.168.1.20", Reachability.REACHABLE, "TCP port 80 open", 7, "printer.local", "mDNS",
            listOf(HostName("printer.local", "mDNS"), HostName("PRN-1", "NetBIOS")), "00:1a:2b:3c:4d:5e",
            "NetBIOS node status", null, "No openly licensed vendor (OUI) database is bundled in this version",
            listOf("_ipp._tcp", "_http._tcp"), false, false, 1234L)
        val gateway = DeviceInfo("192.168.1.1", Reachability.NOT_RESPONDING, "No answer", null, null, null,
            emptyList(), null, null, null, null, emptyList(), true, false, 0L)
        val snap = ScanSnapshot(scanId = 3, mode = ScanMode.SCAN, phase = ScanPhase.COMPLETE, range = "192.168.1.0/24",
            total = 254, probed = 254, found = 1, elapsedMs = 12900, platform = "Android 14 (API 34)",
            methods = listOf("Probe: TCP", "mDNS: 2 responses \"quoted\"\nnew line"), devices = listOf(gateway, printer))
        store.save(snap, now = 42L)
        val back = store.load()!!
        assertEquals(42L, back.savedAt)
        assertEquals("192.168.1.0/24", back.range)
        assertEquals(ScanPhase.COMPLETE, back.phase)
        assertEquals(1, back.found)
        assertEquals(snap.methods, back.methods)
        assertEquals(listOf(gateway, printer), back.devices)
        // A second save replaces the first.
        store.save(snap.copy(range = "10.0.0.0/24", devices = listOf(printer)), now = 43L)
        assertEquals(listOf(printer), store.load()!!.devices)
        store.clear()
        assertNull(store.load())
    }
}
