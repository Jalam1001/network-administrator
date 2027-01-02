package io.github.jalam1001.netadmin.host

import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64

/**
 * Service Monitoring (v0.9.0) on Android: the services the user added, their
 * checks and the rule that judges each answer. The app's monitoring service
 * ([io.github.jalam1001.netadmin.MonitorService]) keeps checking with the app
 * closed, where no page and no WASM core run, so this file holds the few
 * things it needs to decide on its own:
 *
 *  - [judge]: the WASM core's svc.judge rule, written out here. The core
 *    plans every check (the action and its "expect" rule) when the page saves
 *    the service, so nothing here builds a request. The JVM tests compare this
 *    copy with the core's own answers (tests/fixtures/svc-judge.json).
 *  - [record]: keeps a check, drops checks older than 30 days, and says when a
 *    service went down or came back (for the notification).
 *
 * Status, uptime, outages, reports and the detail lines are the core's work,
 * done by the page when it shows them. No Android imports: the JVM tests run it.
 */
class MonitorStore(private val io: Io) {
    interface Io {
        fun load(): String?
        fun save(text: String)
    }

    companion object {
        const val MAX_SERVICES = 25
        const val KEEP_MS = 30L * 86_400_000L
        val CODES = setOf("answered", "timeout", "refused", "unreachable", "closed", "unexpected", "http-error", "no-name", "dns-error", "error")

        private fun round1(x: Double) = Math.round(maxOf(0.0, x) * 10) / 10.0

        private fun errorCode(e: String): String {
            val l = e.lowercase()
            return when {
                "timeout" in l || "timed out" in l -> "timeout"
                "refused" in l || "reset" in l -> "refused"
                "unreachable" in l || "no route" in l || "ehostunreach" in l || "enetunreach" in l -> "unreachable"
                else -> "error"
            }
        }

        private fun b64(s: String?): ByteArray = try { if (s.isNullOrEmpty()) ByteArray(0) else Base64.getMimeDecoder().decode(s) } catch (_: IllegalArgumentException) { ByteArray(0) }

        private fun check(ok: Boolean, ms: Double?, code: String) = JSONObject().put("ok", ok).put("ms", if (ms == null) JSONObject.NULL else round1(ms)).put("code", code)

        /** "HTTP/1.x NNN ..." -> NNN, or null. */
        fun httpStatus(d: ByteArray): Int? {
            if (d.size < 12 || !String(d, 0, 7, Charsets.ISO_8859_1).equals("HTTP/1.") || d[8] != ' '.code.toByte()) return null
            val c = (9..11).map { d[it].toInt() - '0'.code }
            if (c.any { it !in 0..9 }) return null
            return c[0] * 100 + c[1] * 10 + c[2]
        }

        /** The core's svc.judge, rule for rule. [wallMs] is the time from start to answer, used when the host gives none. */
        fun judge(expect: JSONObject, r: JSONObject, wallMs: Double): JSONObject {
            val type = expect.optString("type", "connect")
            if (type == "dns") {
                if (!r.optBoolean("ok")) return check(false, null, "error").put("error", r.optString("error", "not sent"))
                val server = expect.optString("server")
                val id = expect.optInt("id", 0x5356)
                val packets = r.optJSONArray("packets") ?: JSONArray()
                for (i in 0 until packets.length()) {
                    val p = packets.optJSONObject(i) ?: continue
                    if (p.optString("ip") != server) continue
                    val m = b64(p.optString("data"))
                    if (m.size < 12 || (m[2].toInt() and 0x80) == 0) continue
                    if (((m[0].toInt() and 0xff) shl 8 or (m[1].toInt() and 0xff)) != id) continue
                    val ms = if (p.has("rttMs") && !p.isNull("rttMs")) p.optDouble("rttMs") else wallMs
                    val rc = m[3].toInt() and 0x0f
                    val an = (m[6].toInt() and 0xff) shl 8 or (m[7].toInt() and 0xff)
                    val o = when {
                        rc == 0 && an > 0 -> check(true, ms, "answered")
                        rc == 3 || (rc == 0 && an == 0) -> check(false, ms, "no-name")
                        else -> check(false, ms, "dns-error")
                    }
                    return o.put("data", p.optString("data"))
                }
                return check(false, null, "timeout")
            }
            if (!r.optBoolean("ok")) {
                val e = r.optString("error", "")
                val code = errorCode(e)
                return check(false, null, code).apply { if (code == "error") put("error", e) }
            }
            val rtt = if (r.has("rttMs") && !r.isNull("rttMs")) r.optDouble("rttMs") else wallMs
            val first = if (r.has("firstMs") && !r.isNull("firstMs")) r.optDouble("firstMs") else rtt
            val data64 = r.optString("data", "")
            val data = b64(data64)
            fun withData(o: JSONObject) = if (data64.isNotEmpty()) o.put("data", data64) else o
            return when (type) {
                "prefix" -> {
                    val prefix = expect.optString("prefix").toByteArray(Charsets.UTF_8)
                    when {
                        data.isEmpty() -> check(false, rtt, "closed")
                        data.size >= prefix.size && data.copyOf(prefix.size).contentEquals(prefix) -> withData(check(true, first, "answered"))
                        else -> withData(check(false, first, "unexpected"))
                    }
                }
                "http" -> {
                    if (data.isEmpty()) return check(false, rtt, "closed")
                    val n = httpStatus(data) ?: return withData(check(false, first, "unexpected"))
                    withData(if (n < expect.optInt("below", 500)) check(true, first, "answered") else check(false, first, "http-error")).put("n", n)
                }
                else -> check(true, rtt, "answered")
            }
        }

        /** Failed checks at the end of the list. */
        fun trailingFails(list: JSONArray): Int {
            var n = 0
            for (i in list.length() - 1 downTo 0) { if (list.optJSONObject(i)?.optBoolean("ok") == false) n++ else break }
            return n
        }

        fun status(service: JSONObject, list: JSONArray): String = when {
            service.optBoolean("paused") -> "paused"
            list.length() == 0 -> "waiting"
            trailingFails(list) >= maxOf(1, service.optInt("downAfter", 2)) -> "down"
            else -> "up"
        }
    }

    /** What changed with one check: [kind] "down" or "up", and whether the user asked to be told. */
    data class Change(val kind: String, val notify: Boolean, val service: JSONObject, val check: JSONObject, val downSince: Long?)

    private var state: JSONObject = load()

    private fun load(): JSONObject {
        val t = try { io.load() } catch (_: Exception) { null }
        val o = try { if (t.isNullOrBlank()) JSONObject() else JSONObject(t) } catch (_: Exception) { JSONObject() }
        if (!o.has("services")) o.put("services", JSONArray())
        if (!o.has("checks")) o.put("checks", JSONObject())
        if (!o.has("last")) o.put("last", JSONObject())
        if (!o.has("running")) o.put("running", false)
        return o
    }

    private fun persist() = io.save(state.toString())

    @Synchronized fun running(): Boolean = state.optBoolean("running")

    @Synchronized fun setRunning(on: Boolean, now: Long) {
        state.put("running", on)
        if (on) state.put("since", now) else state.remove("since")
        persist()
    }

    @Synchronized fun services(): List<JSONObject> {
        val a = state.getJSONArray("services")
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
    }

    @Synchronized fun checks(id: String): JSONArray = state.getJSONObject("checks").optJSONArray(id) ?: JSONArray()

    /** Everything the page shows: services, checks and the newest answers. */
    @Synchronized fun snapshot(): JSONObject = JSONObject(state.toString())

    /**
     * Add or replace a service. The page sends it as the core checked and
     * planned it: {service, plan: {action, expect}, target}. Only local
     * addresses pass [Rules], whatever the page sends.
     */
    @Synchronized fun save(req: JSONObject, now: Long): JSONObject {
        val s = req.optJSONObject("service") ?: return err("no_service")
        val plan = req.optJSONObject("plan") ?: return err("no_plan")
        val action = plan.optJSONObject("action") ?: return err("no_plan")
        if (!Rules.isLocal(Rules.parseIpv4(action.optString("ip", action.optJSONArray("sends")?.optJSONObject(0)?.optString("ip") ?: "")))) return err("not_local")
        if (!Rules.isLocal(Rules.parseIpv4(s.optString("address")))) return err("not_local")
        val list = state.getJSONArray("services")
        // A new service from the screen has id null (org.json reads that as "null").
        var id = if (s.isNull("id")) "" else s.optString("id", "")
        val idx = (0 until list.length()).firstOrNull { list.optJSONObject(it)?.optString("id") == id && id.isNotEmpty() }
        if (idx == null && list.length() >= MAX_SERVICES) return err("too_many")
        if (id.isEmpty()) { id = "s" + now.toString(36) + (list.length() + 1); s.put("id", id) }
        if (!s.has("createdAt") || s.isNull("createdAt")) s.put("createdAt", now)
        s.put("plan", plan).put("target", req.optString("target", s.optString("address")))
        if (idx == null) list.put(s) else list.put(idx, s)
        persist()
        return JSONObject().put("ok", true).put("id", id)
    }

    @Synchronized fun delete(id: String): JSONObject {
        val list = state.getJSONArray("services")
        val keep = JSONArray()
        for (i in 0 until list.length()) list.optJSONObject(i)?.let { if (it.optString("id") != id) keep.put(it) }
        state.put("services", keep)
        state.getJSONObject("checks").remove(id)
        state.getJSONObject("last").remove(id)
        persist()
        return JSONObject().put("ok", true)
    }

    @Synchronized fun pause(id: String?, paused: Boolean): JSONObject {
        for (s in services()) if (id == null || s.optString("id") == id) s.put("paused", paused)
        persist()
        return JSONObject().put("ok", true)
    }

    /** The services due at [now], and when the next one is due after that (or null). */
    @Synchronized fun due(now: Long, force: Set<String>? = null): Pair<List<JSONObject>, Long?> {
        val due = ArrayList<JSONObject>()
        var next: Long? = null
        for (s in services()) {
            if (s.optBoolean("paused")) continue
            val id = s.optString("id")
            val l = checks(id)
            val lastAt = if (l.length() == 0) 0L else l.optJSONObject(l.length() - 1)?.optLong("at") ?: 0L
            val at = lastAt + s.optInt("intervalMin", 5) * 60_000L
            if ((force != null && (force.isEmpty() || id in force)) || at <= now + 1000) {
                due += s
                val after = now + s.optInt("intervalMin", 5) * 60_000L
                if (next == null || after < next) next = after
            } else if (next == null || at < next) next = at
        }
        return due to next
    }

    /** Keep one check ({at, ok, ms, code, n?, data?}); returns the change, if the service went down or came back. */
    @Synchronized fun record(id: String, check: JSONObject, now: Long): Change? {
        val s = services().firstOrNull { it.optString("id") == id } ?: return null
        val old = checks(id)
        val before = status(s, old)
        val keep = JSONArray()
        var downSince: Long? = null
        for (i in 0 until old.length()) { val c = old.optJSONObject(i) ?: continue; if (c.optLong("at") >= now - KEEP_MS) keep.put(c) }
        val compact = JSONObject().put("at", check.optLong("at")).put("ok", check.optBoolean("ok")).put("ms", check.opt("ms") ?: JSONObject.NULL).put("code", check.optString("code"))
        if (check.has("n")) compact.put("n", check.optInt("n"))
        keep.put(compact)
        state.getJSONObject("checks").put(id, keep)
        state.getJSONObject("last").put(id, check)
        persist()
        val after = status(s, keep)
        if (before == "down" && after == "up") {
            // The outage started at the first of the failed checks before this answer.
            var i = keep.length() - 2
            while (i >= 0 && keep.optJSONObject(i)?.optBoolean("ok") == false) { downSince = keep.optJSONObject(i)?.optLong("at"); i-- }
        }
        val kind = when {
            before != "down" && after == "down" -> "down"
            before == "down" && after == "up" -> "up"
            else -> return null
        }
        val notify = when (s.optString("notify", "both")) { "both" -> true; "down" -> kind == "down"; else -> false }
        return Change(kind, notify, s, check, downSince)
    }

    /** Down services, for the ongoing notification. */
    @Synchronized fun downNames(): List<String> = services().filter { status(it, checks(it.optString("id"))) == "down" }.map { it.optString("name") }

    private fun err(code: String) = JSONObject().put("ok", false).put("error", code)
}
