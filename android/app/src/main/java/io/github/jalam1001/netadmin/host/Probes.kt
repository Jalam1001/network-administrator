package io.github.jalam1001.netadmin.host

import java.io.IOException
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * The network calls the shared WASM core asks the Android host to make.
 * Nothing here decides what to probe or what an answer means; the core does.
 * No Android imports, so the JVM unit tests run these against loopback.
 */
object Probes {
    data class Step(val icmp: Boolean, val tcpPort: Int, val timeoutMs: Int)

    data class Reach(val ok: Boolean, val step: Int = 0, val rttMs: Double = 0.0, val detail: String = "")

    /** Try each step in order and stop at the first that proves the host is up. */
    fun reach(ip: String, steps: List<Step>): Reach {
        val addr = InetAddress.getByName(ip)
        for ((i, s) in steps.withIndex()) {
            val t0 = System.nanoTime()
            val ms = { (System.nanoTime() - t0) / 1e6 }
            if (s.icmp) {
                val ok = try {
                    addr.isReachable(s.timeoutMs) // ICMP echo via the unprivileged ping socket, or TCP port 7
                } catch (_: IOException) {
                    false
                }
                if (ok) return Reach(true, i, ms(), "isReachable")
                continue
            }
            try {
                Socket().use { sock ->
                    sock.connect(InetSocketAddress(addr, s.tcpPort), s.timeoutMs)
                    return Reach(true, i, ms(), "open")
                }
            } catch (e: ConnectException) {
                if (e.message.toString().lowercase(Locale.ROOT).contains("refused")) return Reach(true, i, ms(), "refused")
            } catch (_: SocketTimeoutException) {
                // no answer on this port
            } catch (_: IOException) {
                // unreachable, no route and so on
            }
        }
        return Reach(false)
    }

    data class Send(val ip: String, val port: Int, val data: ByteArray)

    data class Packet(val ip: String, val port: Int, val data: ByteArray)

    data class Udp(val ok: Boolean, val sent: Int, val error: String?, val packets: List<Packet>)

    private val open = ConcurrentHashMap<Int, DatagramSocket>()

    const val MAX_PACKETS = 2048

    /**
     * Send every datagram from one socket, then collect answers for listenMs.
     * Blocks; run it off the main thread. [cancel] ends it early.
     */
    fun udp(id: Int, sends: List<Send>, listenMs: Int): Udp {
        val packets = ArrayList<Packet>()
        var sent = 0
        var error: String? = null
        val socket = try {
            DatagramSocket()
        } catch (e: IOException) {
            return Udp(false, 0, short(e), packets)
        }
        open[id] = socket
        try {
            for (s in sends) {
                try {
                    socket.send(DatagramPacket(s.data, s.data.size, InetAddress.getByName(s.ip), s.port))
                    sent++
                } catch (e: IOException) {
                    error = short(e)
                }
            }
            val end = System.currentTimeMillis() + listenMs
            val buf = ByteArray(9000)
            while (packets.size < MAX_PACKETS) {
                val left = end - System.currentTimeMillis()
                if (left <= 0) break
                socket.soTimeout = left.toInt().coerceAtLeast(1)
                val p = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(p)
                } catch (_: SocketTimeoutException) {
                    break
                } catch (_: IOException) {
                    break // closed by cancel
                }
                val from = p.address?.hostAddress ?: continue
                if (p.address.address.size != 4) continue
                packets += Packet(from, p.port, buf.copyOf(p.length))
            }
        } finally {
            open.remove(id)
            socket.close()
        }
        return Udp(sent > 0 || sends.isEmpty(), sent, error, packets)
    }

    fun cancel(id: Int) {
        open.remove(id)?.close()
    }

    data class Source(val name: String, val ok: Boolean, val text: String? = null, val error: String? = null)

    /** Raw neighbor table text, where the platform allows it. The core parses it. */
    fun neighbors(): List<Source> {
        val out = ArrayList<Source>()
        out += try {
            Source("/proc/net/arp", true, java.io.File("/proc/net/arp").readText())
        } catch (e: Exception) {
            Source("/proc/net/arp", false, error = short(e))
        }
        out += try {
            val p = ProcessBuilder("ip", "-4", "neigh", "show").redirectErrorStream(true).start()
            val text = p.inputStream.bufferedReader().readText()
            val done = p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
            val code = if (done) p.exitValue() else -1
            p.destroy()
            if (code == 0) Source("ip neigh", true, text)
            else Source("ip neigh", false, error = "exit $code" + if (text.isBlank()) "" else ": " + text.trim().take(80))
        } catch (e: Exception) {
            Source("ip neigh", false, error = short(e))
        }
        return out
    }

    fun short(e: Exception): String = (e.message ?: e.javaClass.simpleName).take(80)
}
