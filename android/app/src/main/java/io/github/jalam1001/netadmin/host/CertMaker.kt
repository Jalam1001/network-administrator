package io.github.jalam1001.netadmin.host

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.net.InetAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * A self-signed certificate for the phone server's https address, made on
 * the phone. No certificate authority issues certificates for an address on
 * a home network, so a browser warns the first time and the user chooses to
 * trust it; the SHA-256 fingerprint shown in the app lets them check that
 * the warning is for this phone. The key never leaves the device.
 *
 * Written with plain DER encoding so it needs no libraries and runs on a
 * normal JVM for the tests: EC P-256 key, SHA-256 with ECDSA, the phone's
 * addresses in Subject Alternative Name, server authentication only.
 */
object CertMaker {
    const val SUBJECT = "Network Administrator phone server"
    const val DAYS = 397L

    class Made(val keyPair: KeyPair, val cert: X509Certificate) {
        val fingerprint: String get() = fingerprint(cert)
        /** A PKCS #12 key store holding the key and certificate, protected by [password]. */
        fun keyStore(password: CharArray): KeyStore = KeyStore.getInstance("PKCS12").apply {
            load(null, null)
            setKeyEntry("server", keyPair.private, password, arrayOf(cert))
        }
    }

    fun fingerprint(cert: X509Certificate): String =
        MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString(":") { "%02X".format(it) }

    /** The IPv4 and IPv6 literals and DNS names the certificate covers. */
    fun names(cert: X509Certificate): Set<String> =
        cert.subjectAlternativeNames?.mapNotNull { it[1] as? String }?.map { it.lowercase() }?.toSet() ?: emptySet()

    fun make(addresses: Collection<String>, now: Date = Date(), random: SecureRandom = SecureRandom()): Made {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"), random)
        val kp = kpg.generateKeyPair()
        val serial = ByteArray(16).also { random.nextBytes(it) }
        serial[0] = (serial[0].toInt() and 0x7f).toByte()
        val name = seq(set(seq(oid("2.5.4.3"), utf8(SUBJECT))))
        val alg = seq(oid("1.2.840.10045.4.3.2"))
        val from = Date(now.time - 24L * 3600 * 1000)
        val to = Date(now.time + DAYS * 24 * 3600 * 1000)
        val san = ArrayList<ByteArray>()
        san.add(tlv(0x82, "localhost".toByteArray(Charsets.US_ASCII)))
        for (a in addresses.toSortedSet()) san.add(tlv(0x87, InetAddress.getByName(a).address))
        val ext = seq(
            seq(oid("2.5.29.19"), bool(true), octets(seq())), // basicConstraints: not a CA
            seq(oid("2.5.29.15"), bool(true), octets(bitString(byteArrayOf(0x80.toByte()), unused = 7))), // keyUsage: digitalSignature
            seq(oid("2.5.29.37"), octets(seq(oid("1.3.6.1.5.5.7.3.1")))), // extKeyUsage: serverAuth
            seq(oid("2.5.29.17"), octets(seq(*san.toTypedArray()))), // subjectAltName
        )
        val tbs = seq(
            tlv(0xa0, int(BigInteger.valueOf(2))), // v3
            int(BigInteger(1, serial)),
            alg,
            name,
            seq(time(from), time(to)),
            name,
            kp.public.encoded, // SubjectPublicKeyInfo, already DER
            tlv(0xa3, ext),
        )
        val sig = Signature.getInstance("SHA256withECDSA").run { initSign(kp.private, random); update(tbs); sign() }
        val der = seq(tbs, alg, bitString(sig))
        val cert = CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(der)) as X509Certificate
        cert.verify(kp.public)
        return Made(kp, cert)
    }

    // ---- DER

    private fun len(n: Int): ByteArray = when {
        n < 0x80 -> byteArrayOf(n.toByte())
        n < 0x100 -> byteArrayOf(0x81.toByte(), n.toByte())
        n < 0x10000 -> byteArrayOf(0x82.toByte(), (n shr 8).toByte(), n.toByte())
        else -> byteArrayOf(0x83.toByte(), (n shr 16).toByte(), (n shr 8).toByte(), n.toByte())
    }

    private fun tlv(tag: Int, body: ByteArray): ByteArray = ByteArrayOutputStream().apply {
        write(tag); write(len(body.size)); write(body)
    }.toByteArray()

    private fun cat(parts: Array<out ByteArray>): ByteArray = ByteArrayOutputStream().apply { parts.forEach { write(it) } }.toByteArray()
    private fun seq(vararg parts: ByteArray) = tlv(0x30, cat(parts))
    private fun set(vararg parts: ByteArray) = tlv(0x31, cat(parts))
    private fun int(v: BigInteger) = tlv(0x02, v.toByteArray())
    private fun bool(v: Boolean) = tlv(0x01, byteArrayOf(if (v) 0xff.toByte() else 0))
    private fun octets(b: ByteArray) = tlv(0x04, b)
    private fun utf8(s: String) = tlv(0x0c, s.toByteArray(Charsets.UTF_8))
    private fun bitString(b: ByteArray, unused: Int = 0) = tlv(0x03, byteArrayOf(unused.toByte()) + b)

    private fun time(d: Date): ByteArray {
        val f = SimpleDateFormat("yyMMddHHmmss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        return tlv(0x17, f.format(d).toByteArray(Charsets.US_ASCII)) // UTCTime, fine until 2049
    }

    private fun oid(dotted: String): ByteArray {
        val p = dotted.split('.').map { it.toLong() }
        val out = ByteArrayOutputStream()
        out.write((p[0] * 40 + p[1]).toInt())
        for (v in p.drop(2)) {
            val stack = ArrayList<Int>()
            var x = v
            stack.add((x and 0x7f).toInt())
            x = x shr 7
            while (x > 0) { stack.add(((x and 0x7f) or 0x80).toInt()); x = x shr 7 }
            for (b in stack.reversed()) out.write(b)
        }
        return tlv(0x06, out.toByteArray())
    }
}
