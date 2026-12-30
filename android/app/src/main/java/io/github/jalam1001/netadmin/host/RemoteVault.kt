package io.github.jalam1001.netadmin.host

import org.json.JSONObject

/**
 * Remote Administration (v0.8.0): what the app keeps for SSH. Host keys you
 * trusted (not secret) and, sealed by [Sealer], the passwords you asked it to
 * remember and the SSH keys made on or imported into this phone. On Android
 * the sealer is an AES-GCM key held by the Android key store, which never
 * leaves it; nothing secret is ever written in plain text, and none of it is
 * in an export or reaches the page.
 */
interface Sealer {
    fun seal(plain: ByteArray): String
    fun open(sealed: String): ByteArray
}

/** Where the vault's JSON is kept: the app's private preferences on Android, memory in the tests. */
interface VaultFile {
    fun load(): String?
    fun save(text: String)
}

class MemoryVaultFile : VaultFile {
    @Volatile var text: String? = null
    override fun load() = text
    override fun save(text: String) { this.text = text }
}

class RemoteVault(private val file: VaultFile, private val sealer: Sealer) {
    private fun read(): JSONObject = try { JSONObject(file.load() ?: "{}") } catch (_: Exception) { JSONObject() }
    private fun obj(root: JSONObject, k: String): JSONObject = root.optJSONObject(k) ?: JSONObject().also { root.put(k, it) }

    /** The trusted key of a saved host, if its address and port are the ones it was trusted for. */
    @Synchronized
    fun trusted(id: String, address: String, port: Int): JSONObject? {
        val k = read().optJSONObject("trusted")?.optJSONObject(id) ?: return null
        return if (k.optString("address") == address && k.optInt("port") == port) k else null
    }

    @Synchronized
    fun trust(id: String, address: String, port: Int, key: HostKeyInfo, now: Long = System.currentTimeMillis()): JSONObject {
        val root = read()
        val k = JSONObject().put("address", address).put("port", port).put("alg", key.alg).put("type", key.type).put("sha256", key.sha256).put("trustedAt", now)
        obj(root, "trusted").put(id, k)
        file.save(root.toString())
        return k
    }

    @Synchronized
    fun forget(id: String) {
        val root = read()
        root.optJSONObject("trusted")?.remove(id)
        root.optJSONObject("passwords")?.remove(id)
        file.save(root.toString())
    }

    @Synchronized
    fun setPassword(id: String, password: String?) {
        val root = read()
        if (password == null) root.optJSONObject("passwords")?.remove(id)
        else obj(root, "passwords").put(id, sealer.seal(password.toByteArray(Charsets.UTF_8)))
        file.save(root.toString())
    }

    @Synchronized
    fun password(id: String): String? = read().optJSONObject("passwords")?.optString(id)?.takeIf { it.isNotEmpty() }?.let {
        try { String(sealer.open(it), Charsets.UTF_8) } catch (_: Exception) { null }
    }

    @Synchronized
    fun hasPassword(id: String): Boolean = read().optJSONObject("passwords")?.has(id) == true

    /** SSH keys: id -> {name, type, publicKey, private (sealed), createdAt}. Only the public parts are listed. */
    @Synchronized
    fun keys(): List<JSONObject> {
        val k = read().optJSONObject("keys") ?: return emptyList()
        return k.keys().asSequence().map { id ->
            val x = k.getJSONObject(id)
            JSONObject().put("id", id).put("name", x.optString("name")).put("type", x.optString("type")).put("publicKey", x.optString("publicKey")).put("createdAt", x.optLong("createdAt"))
        }.sortedBy { it.optLong("createdAt") }.toList()
    }

    @Synchronized
    fun addKey(id: String, name: String, type: String, publicKey: String, private: ByteArray, now: Long = System.currentTimeMillis()) {
        val root = read()
        obj(root, "keys").put(id, JSONObject().put("name", name).put("type", type).put("publicKey", publicKey).put("private", sealer.seal(private)).put("createdAt", now))
        file.save(root.toString())
    }

    @Synchronized
    fun privateKey(id: String): ByteArray? = read().optJSONObject("keys")?.optJSONObject(id)?.optString("private")?.takeIf { it.isNotEmpty() }?.let {
        try { sealer.open(it) } catch (_: Exception) { null }
    }

    @Synchronized
    fun deleteKey(id: String) {
        val root = read()
        root.optJSONObject("keys")?.remove(id)
        file.save(root.toString())
    }
}

data class HostKeyInfo(val alg: String, val type: String, val sha256: String) {
    fun json(): JSONObject = JSONObject().put("alg", alg).put("type", type).put("sha256", sha256)
}
