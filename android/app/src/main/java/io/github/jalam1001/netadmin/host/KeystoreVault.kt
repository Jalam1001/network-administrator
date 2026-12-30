package io.github.jalam1001.netadmin.host

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The Android side of [RemoteVault]: an AES-256-GCM key made inside the
 * Android key store (in the phone's secure hardware where it has some), which
 * cannot be read out, seals every password and private key; the sealed text is
 * kept in the app's private preferences, which are left out of backups.
 */
class KeystoreSealer : Sealer {
    companion object { const val ALIAS = "netadmin-remote-vault" }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return g.generateKey()
    }

    override fun seal(plain: ByteArray): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        return "v1:" + Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(c.doFinal(plain), Base64.NO_WRAP)
    }

    override fun open(sealed: String): ByteArray {
        val p = sealed.split(":")
        require(p.size == 3 && p[0] == "v1") { "unknown sealed format" }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(p[1], Base64.NO_WRAP)))
        return c.doFinal(Base64.decode(p[2], Base64.NO_WRAP))
    }
}

class PrefsVaultFile(ctx: Context) : VaultFile {
    private val prefs = ctx.applicationContext.getSharedPreferences("remote_vault", Context.MODE_PRIVATE)
    override fun load(): String? = prefs.getString("vault", null)
    override fun save(text: String) { prefs.edit().putString("vault", text).commit() }
}

/** One vault for the app's screen and the phone server. */
object Vaults {
    @Volatile private var v: RemoteVault? = null
    fun get(ctx: Context): RemoteVault = v ?: synchronized(this) { v ?: RemoteVault(PrefsVaultFile(ctx), KeystoreSealer()).also { v = it } }
}
