package io.github.jalam1001.netadmin.host

import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.ChannelSftp
import com.jcraft.jsch.ChannelShell
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.KeyPair
import com.jcraft.jsch.Session
import com.jcraft.jsch.SftpException
import com.jcraft.jsch.UserInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Remote Administration (v0.8.0) on Android: SSH with the JSch library. The
 * page (the WASM core) decides what to run and reads the answers; this class
 * connects, checks the host key, logs in and passes bytes. The same calls
 * serve the app's own screen (through [HostBridge]) and, when the user turns
 * it on, browsers paired with the phone server (through [AgentServer]).
 *
 * Every connection: the address must be private, link-local or loopback
 * ([Rules]); the host key must be the one trusted for that saved host, checked
 * before any password or key is used; passwords and keys come from the
 * [RemoteVault] (or a password typed for this one connection) and never go back
 * to the page.
 */
class SshRemote(private val vault: RemoteVault, private val via: String = "direct", private val random: SecureRandom = SecureRandom()) {
    companion object {
        const val MAX_FILE = 16 * 1024 * 1024
        const val CONNECT_MS = 10_000
        private const val MAX_SHELLS = 8

        init {
            // Ed25519, Ed448 and Curve25519 through Bouncy Castle, which Android lacks in its own crypto.
            JSch.setConfig("ssh-ed25519", "com.jcraft.jsch.bc.SignatureEd25519")
            JSch.setConfig("ssh-ed448", "com.jcraft.jsch.bc.SignatureEd448")
            JSch.setConfig("keypairgen.eddsa", "com.jcraft.jsch.bc.KeyPairGenEdDSA")
            JSch.setConfig("xdh", "com.jcraft.jsch.bc.XDH")
        }

        fun keyType(alg: String) = when {
            alg == "ssh-ed25519" -> "ED25519"
            alg.startsWith("ecdsa-") -> "ECDSA"
            alg.contains("rsa") -> "RSA"
            else -> alg.uppercase()
        }

        /** OpenSSH's fingerprint of a key blob. */
        fun fingerprint(blob: ByteArray): String =
            "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(blob))

        /** The algorithm name at the start of a key blob (an SSH string). */
        fun blobAlg(blob: ByteArray): String {
            if (blob.size < 4) return "unknown"
            val n = ((blob[0].toInt() and 0xff) shl 24) or ((blob[1].toInt() and 0xff) shl 16) or ((blob[2].toInt() and 0xff) shl 8) or (blob[3].toInt() and 0xff)
            return if (n in 1..64 && blob.size >= 4 + n) String(blob, 4, n, Charsets.US_ASCII) else "unknown"
        }

        private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
        private val USER = Regex("^[A-Za-z0-9._@$\\\\-]{1,32}$")

        fun remotePath(p: String?): Boolean = p != null && p.startsWith("/") && p.length <= 4096 && !p.contains('\u0000') && !p.contains('\n') && !p.contains('\r')
    }

    /** A saved host as the page sends it (no secrets). */
    data class Host(val id: String, val address: String, val port: Int, val user: String, val login: String, val keyId: String?)

    private fun host(o: JSONObject?): Pair<Host?, String?> {
        if (o == null) return null to "bad_host"
        val id = o.optString("id")
        if (!ID.matches(id)) return null to "bad_host"
        val address = o.optString("address").trim()
        if (!Rules.isLocal(Rules.parseIpv4(address))) return null to "not_local"
        val port = o.optInt("port", -1)
        if (port !in 1..65535) return null to "bad_port"
        val user = o.optString("user")
        if (!USER.matches(user) || user.startsWith("-")) return null to "bad_user"
        val login = o.optString("login", "password")
        if (login != "password" && login != "key") return null to "bad_login"
        return Host(id, address, port, user, login, o.optString("keyId").takeIf { it.isNotEmpty() }) to null
    }

    private fun err(code: String, detail: String? = null): JSONObject = JSONObject().put("ok", false).put("error", code).apply { if (detail != null) put("detail", detail) }
    private fun ok(): JSONObject = JSONObject().put("ok", true)

    /** What went wrong, from JSch's exception. */
    fun errorOf(e: Throwable): String {
        val m = (e.message ?: "") + " " + (e.cause?.message ?: "")
        return when {
            m.contains("HostKey has been changed", true) || m.contains("key_changed") -> "key_changed"
            m.contains("reject HostKey", true) || m.contains("UnknownHostKey", true) -> "not_trusted"
            m.contains("Auth fail", true) || m.contains("Auth cancel", true) || m.contains("too many authentication", true) -> "auth_failed"
            m.contains("Connection refused", true) -> "refused"
            m.contains("timeout", true) || m.contains("timed out", true) || m.contains("No route", true) || m.contains("unreachable", true) || m.contains("Network is", true) -> "no_answer"
            else -> "failed"
        }
    }

    /** Remembers the key the host showed; says yes only to the trusted one. */
    private inner class KeyCheck(val h: Host, val probe: Boolean) : HostKeyRepository {
        @Volatile var shown: HostKeyInfo? = null
        @Volatile var state: String = "new"
        override fun check(host: String?, key: ByteArray): Int {
            val info = HostKeyInfo(blobAlg(key), keyType(blobAlg(key)), fingerprint(key))
            shown = info
            val t = vault.trusted(h.id, h.address, h.port)
            state = when {
                t == null -> "new"
                t.optString("sha256") == info.sha256 && t.optString("type") == info.type -> "same"
                else -> "changed"
            }
            if (probe) return HostKeyRepository.NOT_INCLUDED // never log in from a probe
            return when (state) { "same" -> HostKeyRepository.OK; "changed" -> HostKeyRepository.CHANGED; else -> HostKeyRepository.NOT_INCLUDED }
        }
        override fun add(hostkey: HostKey?, ui: UserInfo?) {}
        override fun remove(host: String?, type: String?) {}
        override fun remove(host: String?, type: String?, key: ByteArray?) {}
        override fun getKnownHostsRepositoryID() = "netadmin-vault"
        override fun getHostKey(): Array<HostKey> = emptyArray()
        override fun getHostKey(host: String?, type: String?): Array<HostKey> = emptyArray()
    }

    private fun session(h: Host, check: KeyCheck, password: String?): Session {
        val jsch = JSch()
        jsch.hostKeyRepository = check
        val s = jsch.getSession(h.user, h.address, h.port)
        s.setConfig("StrictHostKeyChecking", "yes")
        s.setConfig("PreferredAuthentications", if (h.login == "key") "publickey" else "password,keyboard-interactive")
        // Ask for the trusted key's own algorithm, so a host with several keys shows that one.
        vault.trusted(h.id, h.address, h.port)?.optString("alg")?.takeIf { it.isNotEmpty() && !check.probe }?.let { alg ->
            s.setConfig("server_host_key", if (alg == "ssh-rsa") "rsa-sha2-512,rsa-sha2-256,ssh-rsa" else alg)
        }
        if (h.login == "key") {
            val id = h.keyId ?: throw JSchException("key_missing")
            val prv = vault.privateKey(id) ?: throw JSchException("key_missing")
            jsch.addIdentity("netadmin-$id", prv, null, null)
        } else if (password != null) {
            s.setPassword(password)
            s.userInfo = object : UserInfo {
                override fun getPassphrase(): String? = null
                override fun getPassword(): String = password
                override fun promptPassword(message: String?) = true
                override fun promptPassphrase(message: String?) = false
                override fun promptYesNo(message: String?) = false
                override fun showMessage(message: String?) {}
            }
        }
        s.timeout = CONNECT_MS
        s.setServerAliveInterval(15_000)
        return s
    }

    /** Connect and log in, or return the error to send to the page. */
    private fun open(h: Host, auth: JSONObject?): Pair<Session?, JSONObject?> {
        if (vault.trusted(h.id, h.address, h.port) == null) return null to err("not_trusted")
        val typed = auth?.optString("password")?.takeIf { it.isNotEmpty() }
        val password = if (h.login == "password") (typed ?: vault.password(h.id) ?: return null to err("password_needed")) else null
        val check = KeyCheck(h, false)
        val s = session(h, check, password)
        return try {
            s.connect(CONNECT_MS)
            if (typed != null && auth?.optBoolean("remember") == true) vault.setPassword(h.id, typed)
            s to null
        } catch (e: JSchException) {
            s.disconnect()
            val code = if (check.state == "changed") "key_changed" else if (e.message == "key_missing") "key_missing" else errorOf(e)
            null to err(code, e.message?.take(200)).apply { if (code == "key_changed") put("key", check.shown?.json()) }
        }
    }

    fun where(): JSONObject = JSONObject().put("ok", true).put("via", via).put("secrets", "keystore").put("canRemember", true)
        .put("logins", JSONArray().put("password").put("key")).put("keys", JSONArray(vault.keys())).put("maxFile", MAX_FILE)

    /** Connect as far as the host key, and say whether it is the trusted one. Never logs in. */
    fun probe(o: JSONObject?): JSONObject {
        val (h, bad) = host(o)
        if (h == null) return err(bad!!)
        val check = KeyCheck(h, true)
        val s = JSch().apply { hostKeyRepository = check }.getSession(h.user, h.address, h.port)
        s.setConfig("StrictHostKeyChecking", "yes")
        s.timeout = CONNECT_MS
        try { s.connect(CONNECT_MS) } catch (e: JSchException) {
            if (check.shown == null) return err(errorOf(e).let { if (it == "not_trusted" || it == "failed") "no_answer" else it }, e.message?.take(200))
        } finally { s.disconnect() }
        val key = check.shown!!
        val t = vault.trusted(h.id, h.address, h.port)
        return ok().put("state", check.state).put("key", key.json())
            .put("trusted", t?.let { JSONObject().put("type", it.optString("type")).put("sha256", it.optString("sha256")).put("trustedAt", it.optLong("trustedAt")) } ?: JSONObject.NULL)
    }

    /** Trust the key the host shows now, if it is the one the page showed the user. */
    fun trust(o: JSONObject?, shown: JSONObject?): JSONObject {
        val (h, bad) = host(o)
        if (h == null) return err(bad!!)
        val p = probe(o)
        if (!p.optBoolean("ok")) return p
        val key = p.getJSONObject("key")
        if (shown == null || key.optString("sha256") != shown.optString("sha256") || key.optString("alg") != shown.optString("alg")) return err("key_changed").put("key", key)
        val k = vault.trust(h.id, h.address, h.port, HostKeyInfo(key.getString("alg"), key.getString("type"), key.getString("sha256")))
        return ok().put("key", JSONObject().put("type", k.optString("type")).put("alg", k.optString("alg")).put("sha256", k.optString("sha256")).put("trustedAt", k.optLong("trustedAt")))
    }

    fun exec(o: JSONObject?, auth: JSONObject?, command: String?, timeoutMs: Long): JSONObject {
        val (h, bad) = host(o)
        if (h == null) return err(bad!!)
        if (command.isNullOrBlank() || command.length > 4000) return err("bad_command")
        val (s, e) = open(h, auth)
        if (s == null) return e!!
        val t0 = System.currentTimeMillis()
        try {
            val ch = s.openChannel("exec") as ChannelExec
            ch.setCommand(command)
            val out = ByteArrayOutputStream()
            val errOut = ByteArrayOutputStream()
            ch.outputStream = out
            ch.setErrStream(errOut)
            ch.inputStream = null
            ch.connect(CONNECT_MS)
            val end = t0 + timeoutMs.coerceIn(1000, 120_000)
            while (!ch.isClosed && System.currentTimeMillis() < end && out.size() < 2_000_000) Thread.sleep(25)
            val timedOut = !ch.isClosed
            val code = if (timedOut) JSONObject.NULL else ch.exitStatus
            ch.disconnect()
            val ms = System.currentTimeMillis() - t0
            return ok().put("code", code).put("out", out.toString("UTF-8")).put("err", errOut.toString("UTF-8").take(4000)).put("ms", ms)
                .put("timedOut", timedOut).put("truncated", out.size() >= 2_000_000)
        } catch (x: Exception) {
            return err(errorOf(x), x.message?.take(200))
        } finally { s.disconnect() }
    }

    fun sftp(o: JSONObject?, auth: JSONObject?, req: JSONObject): JSONObject {
        val (h, bad) = host(o)
        if (h == null) return err(bad!!)
        val path = req.optString("path")
        val to = req.optString("to").takeIf { req.has("to") }
        if (!remotePath(path) || (to != null && !remotePath(to))) return err("bad_path")
        val action = req.optString("action")
        val data = if (action == "put") {
            val b = try { Base64.getDecoder().decode(req.optString("data")) } catch (_: Exception) { return err("bad_data") }
            if (b.size > MAX_FILE) return err("too_large")
            b
        } else null
        if (action !in setOf("ls", "mkdir", "rename", "rm", "rmdir", "get", "put")) return err("bad_action")
        val (s, e) = open(h, auth)
        if (s == null) return e!!
        try {
            val ch = s.openChannel("sftp") as ChannelSftp
            ch.connect(CONNECT_MS)
            try {
                return when (action) {
                    "ls" -> {
                        val lines = StringBuilder()
                        @Suppress("UNCHECKED_CAST")
                        for (x in ch.ls(path) as java.util.Vector<ChannelSftp.LsEntry>) lines.append(x.longname).append('\n')
                        ok().put("text", lines.toString())
                    }
                    "mkdir" -> { ch.mkdir(path); ok() }
                    "rename" -> { ch.rename(path, to); ok() }
                    "rm" -> { ch.rm(path); ok() }
                    "rmdir" -> { ch.rmdir(path); ok() }
                    "get" -> {
                        val size = ch.stat(path).size
                        if (size > MAX_FILE) return err("too_large")
                        val out = ByteArrayOutputStream()
                        ch.get(path, out)
                        ok().put("data", Base64.getEncoder().encodeToString(out.toByteArray())).put("bytes", out.size())
                    }
                    else -> { ch.put(ByteArrayInputStream(data), path, ChannelSftp.OVERWRITE); ok() }
                }
            } finally { ch.disconnect() }
        } catch (x: SftpException) {
            return err(when (x.id) { ChannelSftp.SSH_FX_NO_SUCH_FILE -> "not_found"; ChannelSftp.SSH_FX_PERMISSION_DENIED -> "denied"; else -> "failed" }, x.message?.take(200))
        } catch (x: Exception) {
            return err(errorOf(x), x.message?.take(200))
        } finally { s.disconnect() }
    }

    // ------------------------------------------------------------ terminals

    private class Shell(val session: Session, val channel: ChannelShell) {
        val events = ArrayList<JSONObject>()
        @Volatile var closed = false
        var listener: ((JSONObject) -> Unit)? = null
        val lock = Object()
        @Volatile var first = 0 // index of events[0] after trimming
    }

    private val shells = ConcurrentHashMap<String, Shell>()

    private fun push(sh: Shell, e: JSONObject) {
        synchronized(sh.lock) {
            sh.events.add(e)
            if (sh.events.size > 4000) { sh.events.subList(0, 1000).clear(); sh.first += 1000 }
            sh.lock.notifyAll()
        }
        try { sh.listener?.invoke(e) } catch (t: Throwable) { System.err.println("NetAdmin: terminal event not delivered: $t") }
    }

    /** Open a terminal. [listener] gets each event (the app's own screen); paired browsers read them with [shellEvents]. */
    fun shellOpen(o: JSONObject?, auth: JSONObject?, cols: Int, rows: Int, listener: ((JSONObject) -> Unit)? = null): JSONObject {
        val (h, bad) = host(o)
        if (h == null) return err(bad!!)
        if (shells.size >= MAX_SHELLS) shells.values.filter { it.closed }.forEach { shells.values.remove(it) }
        if (shells.size >= MAX_SHELLS) return err("too_many")
        val (s, e) = open(h, auth)
        if (s == null) return e!!
        return try {
            val ch = s.openChannel("shell") as ChannelShell
            ch.setPtyType("xterm-256color", cols.coerceIn(20, 300), rows.coerceIn(5, 120), 0, 0)
            val input = ch.inputStream
            ch.connect(CONNECT_MS)
            val sid = "s" + java.lang.Long.toHexString(random.nextLong()).padStart(16, '0')
            val sh = Shell(s, ch).also { it.listener = listener }
            shells[sid] = sh
            Thread({
                val buf = ByteArray(16384)
                try {
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        if (n > 0) push(sh, JSONObject().put("type", "data").put("data", Base64.getEncoder().encodeToString(buf.copyOf(n))))
                    }
                } catch (_: Exception) {
                } finally {
                    // Nothing here may throw: this thread's end must never end the app.
                    val code = try { ch.exitStatus } catch (_: Throwable) { -1 }
                    try { ch.disconnect() } catch (_: Throwable) {}
                    try { s.disconnect() } catch (_: Throwable) {}
                    sh.closed = true
                    try { push(sh, JSONObject().put("type", "closed").put("code", code)) } catch (_: Throwable) {}
                }
            }, "netadmin-ssh-$sid").apply { isDaemon = true }.start()
            ok().put("sid", sid)
        } catch (x: Exception) {
            s.disconnect()
            err(errorOf(x), x.message?.take(200))
        }
    }

    fun shellInput(sid: String?, data: String?): JSONObject {
        val sh = shells[sid ?: ""] ?: return err("closed")
        if (sh.closed) return err("closed")
        val b = try { Base64.getDecoder().decode(data ?: "") } catch (_: Exception) { return err("bad_data") }
        if (b.size > 65536) return err("too_large")
        return try { sh.channel.outputStream.apply { write(b); flush() }; ok() } catch (x: Exception) { err("closed") }
    }

    fun shellResize(sid: String?, cols: Int, rows: Int): JSONObject {
        val sh = shells[sid ?: ""] ?: return err("closed")
        sh.channel.setPtySize(cols.coerceIn(20, 300), rows.coerceIn(5, 120), 0, 0)
        return ok()
    }

    fun shellClose(sid: String?): JSONObject {
        val sh = shells.remove(sid ?: "") ?: return ok()
        try { sh.channel.disconnect(); sh.session.disconnect() } catch (_: Exception) {}
        return ok()
    }

    /** Events after index [from]; waits up to [waitMs] for the first one. */
    fun shellEvents(sid: String?, from: Int, waitMs: Long): JSONObject {
        val sh = shells[sid ?: ""] ?: return err("closed")
        synchronized(sh.lock) {
            val end = System.currentTimeMillis() + waitMs.coerceIn(0, 25_000)
            while (sh.first + sh.events.size <= from && !sh.closed) {
                val left = end - System.currentTimeMillis()
                if (left <= 0) break
                sh.lock.wait(left)
            }
            val start = (from - sh.first).coerceAtLeast(0).coerceAtMost(sh.events.size)
            return ok().put("events", JSONArray(sh.events.subList(start, sh.events.size).toList())).put("next", sh.first + sh.events.size).put("closed", sh.closed)
        }
    }

    fun closeAll() {
        for (k in shells.keys.toList()) shellClose(k)
    }

    // ----------------------------------------------------------------- keys

    private fun newId(): String = "k" + java.lang.Long.toHexString(random.nextLong() and Long.MAX_VALUE)

    /** Make a new Ed25519 key on this phone. Only its public part goes to the page. */
    fun keyNew(name: String?): JSONObject {
        val n = name?.trim()?.take(60)?.ifEmpty { null } ?: "Phone key ${vault.keys().size + 1}"
        val kp = KeyPair.genKeyPair(JSch(), KeyPair.ED25519)
        return saveKey(kp, n)
    }

    private fun saveKey(kp: KeyPair, name: String): JSONObject {
        val pub = ByteArrayOutputStream().also { kp.writePublicKey(it, "netadmin " + name.replace(Regex("[^A-Za-z0-9._ -]"), "").replace(' ', '-')) }.toString("UTF-8").trim()
        // OpenSSH format (the older PEM format has no Ed25519), without a passphrase: the vault seals it.
        val prv = ByteArrayOutputStream().also { kp.writeOpenSSHv1PrivateKey(it, null) }.toByteArray()
        val id = newId()
        val type = when (kp.keyType) { KeyPair.ED25519 -> "ED25519"; KeyPair.ECDSA -> "ECDSA"; KeyPair.RSA -> "RSA"; KeyPair.ED448 -> "ED448"; else -> "KEY" }
        vault.addKey(id, name, type, pub, prv)
        kp.dispose()
        return ok().put("key", JSONObject().put("id", id).put("name", name).put("type", type).put("publicKey", pub))
    }

    /** Import a private key file (OpenSSH or PEM). A passphrase, if it has one, is used once to open it. */
    fun keyImport(name: String?, text: String?, passphrase: String?): JSONObject {
        val bytes = (text ?: "").toByteArray(Charsets.UTF_8)
        if (bytes.isEmpty() || bytes.size > 64 * 1024) return err("bad_key")
        val kp = try { KeyPair.load(JSch(), bytes, null) } catch (_: Exception) { return err("bad_key") }
        if (kp.isEncrypted && (passphrase.isNullOrEmpty() || !kp.decrypt(passphrase))) return err(if (passphrase.isNullOrEmpty()) "passphrase_needed" else "wrong_passphrase")
        return saveKey(kp, name?.trim()?.take(60)?.ifEmpty { null } ?: "Imported key ${vault.keys().size + 1}")
    }

    /** One call per request: {op, ...}, the same calls as the computer agent's POST /api/remote. */
    fun call(b: JSONObject): JSONObject = try {
        when (b.optString("op")) {
            "where" -> where()
            "probe" -> probe(b.optJSONObject("host"))
            "trust" -> trust(b.optJSONObject("host"), b.optJSONObject("key"))
            "forget" -> { b.optString("hostId").takeIf { ID.matches(it) }?.let { vault.forget(it) }; ok() }
            "setPassword" -> {
                val id = b.optString("hostId")
                if (!ID.matches(id)) err("bad_host") else { vault.setPassword(id, b.optString("password").takeIf { b.has("password") && it.isNotEmpty() }); ok() }
            }
            "hasPassword" -> ok().put("has", vault.hasPassword(b.optString("hostId")))
            "exec" -> exec(b.optJSONObject("host"), b.optJSONObject("auth"), b.optString("command"), b.optLong("timeoutMs", 30_000))
            "sftp" -> sftp(b.optJSONObject("host"), b.optJSONObject("auth"), b)
            "shellOpen" -> shellOpen(b.optJSONObject("host"), b.optJSONObject("auth"), b.optInt("cols", 80), b.optInt("rows", 24))
            "shellInput" -> shellInput(b.optString("sid"), b.optString("data"))
            "shellResize" -> shellResize(b.optString("sid"), b.optInt("cols", 80), b.optInt("rows", 24))
            "shellClose" -> shellClose(b.optString("sid"))
            "shellEvents" -> shellEvents(b.optString("sid"), b.optInt("from", 0), b.optLong("waitMs", 25_000))
            "keys" -> ok().put("keys", JSONArray(vault.keys()))
            "keyNew" -> keyNew(b.optString("name"))
            "keyImport" -> keyImport(b.optString("name"), b.optString("text"), b.optString("passphrase").takeIf { it.isNotEmpty() })
            "keyDelete" -> { vault.deleteKey(b.optString("id")); ok() }
            else -> err("bad_op")
        }
    } catch (e: Exception) {
        err("failed", e.javaClass.simpleName + ": " + (e.message ?: "").take(160))
    }
}
