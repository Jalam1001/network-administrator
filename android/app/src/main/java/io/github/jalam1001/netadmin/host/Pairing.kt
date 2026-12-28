package io.github.jalam1001.netadmin.host

import java.security.MessageDigest
import java.security.SecureRandom

/** Where paired devices are remembered: SharedPreferences on Android, memory in the tests. */
interface TokenStore {
    fun load(): Set<String>
    fun save(hashes: Set<String>)
}

class MemoryTokenStore : TokenStore {
    private var s: Set<String> = emptySet()
    override fun load() = s
    override fun save(hashes: Set<String>) { s = hashes }
}

/**
 * Pairing for other devices on the network. The phone shows a 6-digit code;
 * a page that sends the right code gets a long random token, which it sends
 * with every later request. Only a SHA-256 hash of each token is kept. The
 * code changes after each pairing and after [MAX_TRIES] wrong tries, so
 * guessing it is not practical: after that pairing also waits [LOCK_MS]
 * before it takes another try.
 */
class Pairing(private val store: TokenStore, private val random: SecureRandom = SecureRandom(), private val clock: () -> Long = System::currentTimeMillis) {
    companion object {
        const val MAX_TRIES = 5
        const val LOCK_MS = 30_000L
    }
    private var lockedUntil = 0L

    /** True while pairing waits after too many wrong codes. */
    val locked: Boolean get() = clock() < lockedUntil

    @Volatile var code: String = newCode()
        private set
    private var wrong = 0
    /** Called with the new code whenever it changes, so the app can show it. */
    var onCodeChanged: ((String) -> Unit)? = null

    private fun newCode() = "%06d".format(random.nextInt(1_000_000))

    private fun hash(token: String) = MessageDigest.getInstance("SHA-256").digest(token.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun rotate() {
        code = newCode()
        wrong = 0
        onCodeChanged?.invoke(code)
    }

    val paired: Int get() = store.load().size

    /** The token for a right code, or null. */
    @Synchronized
    fun pair(given: String?): String? {
        if (locked) return null
        val g = given?.filter { it.isDigit() } ?: ""
        if (g.length != 6 || !MessageDigest.isEqual(g.toByteArray(), code.toByteArray())) {
            if (++wrong >= MAX_TRIES) { lockedUntil = clock() + LOCK_MS; rotate() }
            return null
        }
        val t = ByteArray(32).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        store.save(store.load() + hash(t))
        rotate()
        return t
    }

    fun valid(token: String?): Boolean = token != null && token.length == 64 && hash(token) in store.load()

    @Synchronized
    fun forgetAll() {
        store.save(emptySet())
        rotate()
    }
}
