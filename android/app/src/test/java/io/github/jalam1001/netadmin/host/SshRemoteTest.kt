package io.github.jalam1001.netadmin.host

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.BeforeClass
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runners.MethodSorters
import java.net.InetSocketAddress
import java.net.Socket
import java.util.Base64

/**
 * Remote Administration (v0.8.0) on the phone's side, on the JVM: SSH with
 * JSch against the test SSH server from scripts/ssh-fixture.sh
 * (127.0.0.1:2222). Skipped when it is not running. Never connects anywhere else.
 */
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class SshRemoteTest {
    /** Stands in for the Android key store: reversible, but never plain text. */
    class TestSealer : Sealer {
        override fun seal(plain: ByteArray) = "x:" + Base64.getEncoder().encodeToString(plain.map { (it.toInt() xor 0x5a).toByte() }.toByteArray())
        override fun open(sealed: String) = Base64.getDecoder().decode(sealed.removePrefix("x:")).map { (it.toInt() xor 0x5a).toByte() }.toByteArray()
    }

    companion object {
        val PW = System.getenv("FIXTURE_PASSWORD") ?: "fixture-Pass-2026"
        val file = MemoryVaultFile()
        val vault = RemoteVault(file, TestSealer())
        val remote = SshRemote(vault)
        val host = JSONObject().put("id", "h-jvm").put("address", "127.0.0.1").put("port", 2222).put("user", "netadmin-test").put("login", "password")
        var up = false

        @BeforeClass @JvmStatic fun fixture() {
            up = try { Socket().use { it.connect(InetSocketAddress("127.0.0.1", 2222), 1000) }; true } catch (_: Exception) { false }
            println("SSH fixture on 127.0.0.1:2222: ${if (up) "running" else "not running, SSH tests skipped"}")
        }
    }

    private fun need() = assumeTrue("needs scripts/ssh-fixture.sh", up)
    private fun call(vararg kv: Pair<String, Any?>) = remote.call(JSONObject().apply { for ((k, v) in kv) put(k, v ?: JSONObject.NULL) })
    private val auth get() = JSONObject().put("password", PW)

    @Test fun a_checks() {
        assertEquals("not_local", call("op" to "probe", "host" to JSONObject(host.toString()).put("address", "8.8.8.8")).optString("error"))
        assertEquals("bad_user", call("op" to "probe", "host" to JSONObject(host.toString()).put("user", "-oProxyCommand=x")).optString("error"))
        assertEquals("bad_host", call("op" to "probe", "host" to JSONObject(host.toString()).put("id", "../x")).optString("error"))
        assertEquals("ssh-ed25519", SshRemote.blobAlg(byteArrayOf(0, 0, 0, 11) + "ssh-ed25519".toByteArray() + byteArrayOf(1, 2)))
        assertEquals("SHA256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0", SshRemote.fingerprint("abc".toByteArray()))
    }

    @Test fun b_first_connection_needs_trust() {
        need()
        val p = call("op" to "probe", "host" to host)
        assertTrue(p.toString(), p.optBoolean("ok"))
        assertEquals("new", p.optString("state"))
        assertEquals("ED25519", p.getJSONObject("key").optString("type"))
        assertEquals("not_trusted", call("op" to "exec", "host" to host, "auth" to auth, "command" to "echo hi").optString("error"))
        val t = call("op" to "trust", "host" to host, "key" to p.getJSONObject("key"))
        assertTrue(t.toString(), t.optBoolean("ok"))
        assertEquals("same", call("op" to "probe", "host" to host).optString("state"))
    }

    @Test fun c_password_login_and_remember() {
        need()
        val r = call("op" to "exec", "host" to host, "auth" to auth, "command" to "echo hello; id -un; exit 3")
        assertTrue(r.toString(), r.optBoolean("ok"))
        assertEquals("hello\nnetadmin-test\n", r.optString("out"))
        assertEquals(3, r.optInt("code"))
        assertEquals("auth_failed", call("op" to "exec", "host" to host, "auth" to JSONObject().put("password", "wrong"), "command" to "echo").optString("error"))
        assertEquals("password_needed", call("op" to "exec", "host" to host, "command" to "echo").optString("error"))
        // Remembered: sealed in the vault, never in plain text.
        call("op" to "exec", "host" to host, "auth" to JSONObject().put("password", PW).put("remember", true), "command" to "true")
        assertFalse("the vault never holds the password in plain text", file.text!!.contains(PW))
        assertTrue(call("op" to "hasPassword", "hostId" to "h-jvm").optBoolean("has"))
        assertEquals("ok\n", call("op" to "exec", "host" to host, "command" to "echo ok").optString("out"))
    }

    @Test fun d_system_information_command() {
        need()
        val r = call("op" to "exec", "host" to host, "command" to "echo @@uname; uname -snrm; echo @@end")
        assertTrue(r.optString("out").contains("@@end"))
    }

    @Test fun e_changed_key_stops_before_login() {
        need()
        val root = JSONObject(file.text!!)
        root.getJSONObject("trusted").getJSONObject("h-jvm").put("sha256", "SHA256:not-the-key")
        file.text = root.toString()
        assertEquals("changed", call("op" to "probe", "host" to host).optString("state"))
        val r = call("op" to "exec", "host" to host, "command" to "echo hi")
        assertEquals(r.toString(), "key_changed", r.optString("error"))
        assertNotNull(r.optJSONObject("key"))
        val p = call("op" to "probe", "host" to host)
        assertTrue(call("op" to "trust", "host" to host, "key" to p.getJSONObject("key")).optBoolean("ok"))
        // Trusting a key the host does not show is refused.
        assertEquals("key_changed", call("op" to "trust", "host" to host, "key" to JSONObject().put("alg", "ssh-ed25519").put("sha256", "SHA256:x")).optString("error"))
    }

    @Test fun f_files() {
        need()
        val home = "/home/netadmin-test/files"
        val ls = call("op" to "sftp", "host" to host, "action" to "ls", "path" to home)
        assertTrue(ls.toString(), ls.optBoolean("ok"))
        assertTrue(ls.optString("text").contains("hello.txt"))
        val data = Base64.getEncoder().encodeToString("from the phone\n".toByteArray())
        assertTrue(call("op" to "sftp", "host" to host, "action" to "put", "path" to "$home/phone.txt", "data" to data).optBoolean("ok"))
        val get = call("op" to "sftp", "host" to host, "action" to "get", "path" to "$home/phone.txt")
        assertEquals("from the phone\n", String(Base64.getDecoder().decode(get.optString("data"))))
        assertTrue(call("op" to "sftp", "host" to host, "action" to "rename", "path" to "$home/phone.txt", "to" to "$home/phone2.txt").optBoolean("ok"))
        assertTrue(call("op" to "sftp", "host" to host, "action" to "mkdir", "path" to "$home/made").optBoolean("ok"))
        assertTrue(call("op" to "sftp", "host" to host, "action" to "rmdir", "path" to "$home/made").optBoolean("ok"))
        assertTrue(call("op" to "sftp", "host" to host, "action" to "rm", "path" to "$home/phone2.txt").optBoolean("ok"))
        assertEquals("not_found", call("op" to "sftp", "host" to host, "action" to "get", "path" to "$home/phone2.txt").optString("error"))
        assertEquals("bad_path", call("op" to "sftp", "host" to host, "action" to "ls", "path" to "x").optString("error"))
    }

    @Test fun g_terminal() {
        need()
        val o = call("op" to "shellOpen", "host" to host, "cols" to 90, "rows" to 30)
        assertTrue(o.toString(), o.optBoolean("ok"))
        val sid = o.getString("sid")
        call("op" to "shellInput", "sid" to sid, "data" to Base64.getEncoder().encodeToString("echo \$((6*7))-term; tput cols\r".toByteArray()))
        var from = 0
        val text = StringBuilder()
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end && !(text.contains("42-term") && text.contains("90"))) {
            val e = call("op" to "shellEvents", "sid" to sid, "from" to from, "waitMs" to 2000)
            from = e.optInt("next")
            val ev = e.getJSONArray("events")
            for (i in 0 until ev.length()) ev.getJSONObject(i).optString("data").takeIf { it.isNotEmpty() }?.let { text.append(String(Base64.getDecoder().decode(it))) }
        }
        assertTrue(text.toString(), text.contains("42-term"))
        assertTrue("the terminal is 90 columns: $text", Regex("\\b90\\b").containsMatchIn(text))
        assertTrue(call("op" to "shellClose", "sid" to sid).optBoolean("ok"))
    }

    @Test fun h_keys_made_on_the_phone() {
        need()
        val k = call("op" to "keyNew", "name" to "Phone key 1")
        assertTrue(k.toString(), k.optBoolean("ok"))
        val key = k.getJSONObject("key")
        assertTrue(key.optString("publicKey").startsWith("ssh-ed25519 "))
        assertFalse("no private key in what the page gets", k.toString().contains("PRIVATE"))
        assertFalse("the private key is sealed", file.text!!.contains("PRIVATE KEY"))
        assertEquals(1, call("op" to "keys").getJSONArray("keys").length())
        // Put its public key on the host (as a user would), then log in with it.
        val ak = "/home/netadmin-test/.ssh/authorized_keys"
        val old = String(Base64.getDecoder().decode(call("op" to "sftp", "host" to host, "action" to "get", "path" to ak).optString("data")))
        val put = call("op" to "sftp", "host" to host, "action" to "put", "path" to ak, "data" to Base64.getEncoder().encodeToString((old.trimEnd() + "\n" + key.optString("publicKey") + "\n").toByteArray()))
        assertTrue(put.toString(), put.optBoolean("ok"))
        val kh = JSONObject(host.toString()).put("id", "h-jvm-phonekey").put("login", "key").put("keyId", key.getString("id"))
        call("op" to "trust", "host" to kh, "key" to call("op" to "probe", "host" to kh).getJSONObject("key"))
        val r = call("op" to "exec", "host" to kh, "command" to "echo phone-key-login")
        assertEquals(r.toString(), "phone-key-login\n", r.optString("out"))
        call("op" to "sftp", "host" to host, "action" to "put", "path" to ak, "data" to Base64.getEncoder().encodeToString(old.toByteArray()))
    }

    @Test fun i_key_import_and_login() {
        need()
        val path = System.getenv("FIXTURE_CLIENT_KEY") ?: (System.getProperty("user.home") + "/.ssh/id_ed25519")
        val f = java.io.File(path)
        assumeTrue("no client key at $path", f.canRead())
        val imp = call("op" to "keyImport", "name" to "Computer key", "text" to f.readText())
        assertTrue(imp.toString(), imp.optBoolean("ok"))
        val id = imp.getJSONObject("key").getString("id")
        val kh = JSONObject(host.toString()).put("id", "h-jvm-key").put("login", "key").put("keyId", id)
        val p = call("op" to "probe", "host" to kh)
        call("op" to "trust", "host" to kh, "key" to p.getJSONObject("key"))
        val r = call("op" to "exec", "host" to kh, "command" to "echo key-login")
        assertEquals(r.toString(), "key-login\n", r.optString("out"))
        assertEquals("bad_key", call("op" to "keyImport", "text" to "not a key").optString("error"))
    }
}
