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

    data class Packet(val ip: String, val port: Int, val data: ByteArray, val rttMs: Double = 0.0)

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
        val t0 = System.nanoTime()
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
                packets += Packet(from, p.port, buf.copyOf(p.length), Math.round((System.nanoTime() - t0) / 1e5) / 10.0)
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

    data class Svc(val ok: Boolean, val rttMs: Double = 0.0, val firstMs: Double? = null, val data: ByteArray = ByteArray(0), val error: String? = null)

    /**
     * Service Monitoring (v0.9.0): connect to ip:port (TLS for HTTPS, where the
     * certificate is not checked: devices on a home network use their own),
     * send [send] if any, and read up to [readBytes] bytes until the other side
     * closes or [timeoutMs] runs out. What the answer means is for the core's
     * rule (MonitorStore.judge and the WASM core's svc.judge).
     */
    fun svc(ip: String, port: Int, tls: Boolean, send: ByteArray?, readBytes: Int, timeoutMs: Int): Svc {
        val t0 = System.nanoTime()
        val ms = { Math.round((System.nanoTime() - t0) / 1e5) / 10.0 }
        var sock: Socket? = null
        try {
            val plain = Socket()
            sock = plain
            plain.connect(InetSocketAddress(InetAddress.getByName(ip), port), timeoutMs)
            val rtt = ms()
            if (readBytes <= 0 && send == null) return Svc(true, rtt)
            plain.soTimeout = timeoutMs
            val s: Socket = if (tls) {
                val ctx = javax.net.ssl.SSLContext.getInstance("TLS")
                ctx.init(null, arrayOf<javax.net.ssl.TrustManager>(TrustAll), java.security.SecureRandom())
                (ctx.socketFactory.createSocket(plain, ip, port, true) as javax.net.ssl.SSLSocket).also { it.soTimeout = timeoutMs; it.startHandshake(); sock = it }
            } else plain
            if (send != null) { s.getOutputStream().write(send); s.getOutputStream().flush() }
            val buf = ByteArray(readBytes.coerceIn(1, 1024))
            var got = 0
            var first: Double? = null
            val input = s.getInputStream()
            val end = System.currentTimeMillis() + timeoutMs
            while (got < buf.size) {
                val left = end - System.currentTimeMillis()
                if (left <= 0) break
                s.soTimeout = left.toInt().coerceAtLeast(1)
                val n = try { input.read(buf, got, buf.size - got) } catch (_: SocketTimeoutException) { if (got == 0) return Svc(false, rtt, error = "timeout") else break }
                if (n < 0) break
                if (first == null) first = ms()
                got += n
                // A status line or a greeting is all the rule reads: stop at the first line end once there is one.
                if (buf.copyOf(got).contains('\n'.code.toByte())) break
            }
            return Svc(true, rtt, first, buf.copyOf(got))
        } catch (_: SocketTimeoutException) {
            return Svc(false, error = "timeout")
        } catch (e: ConnectException) {
            return Svc(false, error = e.message ?: "connection refused")
        } catch (e: IOException) {
            return Svc(false, error = short(e))
        } catch (e: java.security.GeneralSecurityException) {
            return Svc(false, error = short(e))
        } finally {
            try { sock?.close() } catch (_: IOException) {}
        }
    }

    /** Service checks only ask whether a device on the home network answers; its own certificate is accepted. */
    private object TrustAll : javax.net.ssl.X509TrustManager {
        override fun checkClientTrusted(chain: Array<java.security.cert.X509Certificate>?, authType: String?) {}
        override fun checkServerTrusted(chain: Array<java.security.cert.X509Certificate>?, authType: String?) {}
        override fun getAcceptedIssuers(): Array<java.security.cert.X509Certificate> = emptyArray()
    }
}
