package io.github.jalam1001.netadmin.host

import android.content.Context
import android.net.wifi.WifiManager
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Carries out the WASM core's actions (reach, udp, svc, neighbors) on this device,
 * after checking each one against [Rules]. Shared by the in-app bridge
 * ([HostBridge]) and the local server for browsers ([AgentService]), so both
 * behave the same. Results are reported one by one through onResult, from
 * worker threads.
 */
class ActionRunner(context: Context) : AgentHandler {
    private val ctx = context.applicationContext
    val networks = NetworkReader(ctx)
    private val probes: ExecutorService = Executors.newFixedThreadPool(64) { r -> Thread(r, "netadmin-probe").apply { isDaemon = true } }
    private val io: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "netadmin-io").apply { isDaemon = true } }
    private val cancelled: MutableSet<Int> = Collections.newSetFromMap(ConcurrentHashMap())

    override fun hostInfo(): JSONObject = networks.hostInfo()

    override fun cancel(ids: JSONArray) {
        for (i in 0 until ids.length()) {
            cancelled += ids.optInt(i)
            Probes.cancel(ids.optInt(i))
        }
    }

    private fun refused(id: Int, why: String) = JSONObject().put("id", id).put("ok", false).put("error", "refused: $why")

    override fun run(actions: JSONArray, onResult: (JSONObject) -> Unit) {
        val dns by lazy { networks.dnsServers() }
        for (i in 0 until actions.length()) {
            val a = actions.optJSONObject(i) ?: continue
            val id = a.optInt("id")
            when (a.optString("kind")) {
                "reach" -> {
                    val ip = a.optString("ip")
                    val st = a.optJSONArray("steps") ?: JSONArray()
                    val steps = (0 until st.length()).mapNotNull { j ->
                        st.optJSONObject(j)?.let { s -> Probes.Step(s.optBoolean("icmp"), s.optInt("tcp"), s.optInt("timeoutMs")) }
                    }
                    val why = Rules.checkReach(ip, steps, a.optString("purpose"))
                    if (why != null) {
                        onResult(refused(id, why))
                        continue
                    }
                    probes.execute {
                        if (id in cancelled) return@execute onResult(JSONObject().put("id", id).put("ok", false).put("error", "cancelled"))
                        val r = Probes.reach(ip, steps)
                        val o = JSONObject().put("id", id).put("ok", r.ok)
                        if (r.ok) o.put("step", r.step).put("rttMs", r.rttMs).put("detail", r.detail)
                        onResult(o)
                    }
                }
                "udp" -> {
                    val sa = a.optJSONArray("sends") ?: JSONArray()
                    val sends = (0 until sa.length()).mapNotNull { j ->
                        sa.optJSONObject(j)?.let { s ->
                            val data = try { Base64.decode(s.optString("data"), Base64.DEFAULT) } catch (_: IllegalArgumentException) { ByteArray(Rules.MAX_PAYLOAD + 1) }
                            Probes.Send(s.optString("ip"), s.optInt("port"), data)
                        }
                    }
                    val listen = a.optInt("listenMs")
                    val multicast = a.optBoolean("multicast")
                    io.execute {
                        val why = Rules.checkUdp(sends, listen, dns)
                        if (why != null) return@execute onResult(refused(id, why))
                        val lock = if (multicast) multicastLock() else null
                        val r = try { Probes.udp(id, sends, listen) } finally { lock?.release() }
                        val packets = JSONArray()
                        for (p in r.packets) packets.put(JSONObject().put("ip", p.ip).put("port", p.port).put("rttMs", p.rttMs).put("data", Base64.encodeToString(p.data, Base64.NO_WRAP)))
                        onResult(JSONObject().put("id", id).put("ok", r.ok).put("sent", r.sent).put("error", r.error ?: JSONObject.NULL).put("packets", packets))
                    }
                }
                "svc" -> {
                    val ip = a.optString("ip")
                    val port = a.optInt("port")
                    val send = if (a.has("send")) try { Base64.decode(a.optString("send"), Base64.DEFAULT) } catch (_: IllegalArgumentException) { ByteArray(Rules.MAX_PAYLOAD + 1) } else null
                    val read = a.optInt("readBytes")
                    val timeout = a.optInt("timeoutMs")
                    val why = Rules.checkSvc(ip, port, send, read, timeout)
                    if (why != null) {
                        onResult(refused(id, why))
                        continue
                    }
                    io.execute { onResult(svcJson(id, Probes.svc(ip, port, a.optBoolean("tls"), send, read, timeout))) }
                }
                "neighbors" -> io.execute {
                    val sources = JSONArray()
                    for (s in Probes.neighbors()) sources.put(JSONObject().put("name", s.name).put("ok", s.ok).put("text", s.text ?: JSONObject.NULL).put("error", s.error ?: JSONObject.NULL))
                    onResult(JSONObject().put("id", id).put("ok", true).put("sources", sources))
                }
                else -> onResult(refused(id, "unknown action"))
            }
        }
    }

    companion object {
        fun svcJson(id: Int, r: Probes.Svc): JSONObject = JSONObject().put("id", id).put("ok", r.ok).apply {
            if (r.ok) {
                put("rttMs", r.rttMs)
                if (r.firstMs != null) put("firstMs", r.firstMs)
                put("data", Base64.encodeToString(r.data, Base64.NO_WRAP))
            } else put("error", r.error ?: "error")
        }
    }

    /** mDNS replies need a multicast lock on most Wi-Fi drivers (CHANGE_WIFI_MULTICAST_STATE). */
    private fun multicastLock(): WifiManager.MulticastLock? = try {
        ctx.getSystemService(WifiManager::class.java)?.createMulticastLock("netadmin-mdns")?.apply {
            setReferenceCounted(false)
            acquire()
        }
    } catch (_: RuntimeException) {
        null
    }

    fun close() {
        probes.shutdownNow()
        io.shutdownNow()
    }
}
