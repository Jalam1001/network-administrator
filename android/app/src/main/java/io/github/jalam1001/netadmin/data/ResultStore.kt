package io.github.jalam1001.netadmin.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import io.github.jalam1001.netadmin.discovery.DeviceInfo
import io.github.jalam1001.netadmin.discovery.HostName
import io.github.jalam1001.netadmin.discovery.Reachability
import io.github.jalam1001.netadmin.discovery.ScanPhase
import io.github.jalam1001.netadmin.discovery.ScanSnapshot
import org.json.JSONArray
import org.json.JSONObject

/** The most recent discovery result, as kept on this device. */
data class SavedScan(
    val savedAt: Long,
    val range: String?,
    val phase: ScanPhase,
    val elapsedMs: Long,
    val total: Int,
    val probed: Int,
    val found: Int,
    val platform: String?,
    val methods: List<String>,
    val devices: List<DeviceInfo>,
)

/**
 * Keeps the last scan result in a private SQLite database (app storage only,
 * excluded from backup, never sent anywhere). One scan row and its devices.
 * Every method does disk I/O: call from a background dispatcher.
 */
class ResultStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, DB_NAME, null, DB_VERSION) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE scan (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                saved_at INTEGER NOT NULL,
                range_text TEXT,
                phase TEXT NOT NULL,
                elapsed_ms INTEGER NOT NULL,
                total INTEGER NOT NULL,
                probed INTEGER NOT NULL,
                found INTEGER NOT NULL,
                platform TEXT,
                methods TEXT NOT NULL)"""
        )
        db.execSQL(
            """CREATE TABLE device (
                position INTEGER PRIMARY KEY,
                ip TEXT NOT NULL,
                reachability TEXT,
                method TEXT,
                rtt_ms INTEGER,
                hostname TEXT,
                hostname_source TEXT,
                names TEXT NOT NULL,
                mac TEXT,
                mac_source TEXT,
                manufacturer TEXT,
                manufacturer_note TEXT,
                services TEXT NOT NULL,
                is_gateway INTEGER NOT NULL,
                is_self INTEGER NOT NULL,
                last_seen INTEGER NOT NULL)"""
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Only one schema so far.
    }

    /** Replace the saved result with this snapshot. Returns what was saved. */
    fun save(s: ScanSnapshot, devices: List<DeviceInfo> = s.devices, now: Long = System.currentTimeMillis()): SavedScan {
        val saved = SavedScan(now, s.range, s.phase, s.elapsedMs, s.total, s.probed,
            devices.count { it.reachability != Reachability.NOT_RESPONDING }, s.platform, s.methods, devices)
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("device", null, null)
            db.delete("scan", null, null)
            db.insertOrThrow("scan", null, ContentValues().apply {
                put("id", 1)
                put("saved_at", saved.savedAt)
                put("range_text", saved.range)
                put("phase", saved.phase.key)
                put("elapsed_ms", saved.elapsedMs)
                put("total", saved.total)
                put("probed", saved.probed)
                put("found", saved.found)
                put("platform", saved.platform)
                put("methods", JSONArray(saved.methods).toString())
            })
            devices.forEachIndexed { i, d ->
                db.insertOrThrow("device", null, ContentValues().apply {
                    put("position", i)
                    put("ip", d.ip)
                    put("reachability", d.reachability?.key)
                    put("method", d.method)
                    put("rtt_ms", d.rttMs)
                    put("hostname", d.hostname)
                    put("hostname_source", d.hostnameSource)
                    put("names", JSONArray(d.names.map { JSONObject().put("name", it.name).put("source", it.source) }).toString())
                    put("mac", d.mac)
                    put("mac_source", d.macSource)
                    put("manufacturer", d.manufacturer)
                    put("manufacturer_note", d.manufacturerNote)
                    put("services", JSONArray(d.services).toString())
                    put("is_gateway", if (d.isGateway) 1 else 0)
                    put("is_self", if (d.isSelf) 1 else 0)
                    put("last_seen", d.lastSeen)
                })
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return saved
    }

    fun load(): SavedScan? {
        val db = readableDatabase
        db.rawQuery("SELECT saved_at, range_text, phase, elapsed_ms, total, probed, found, platform, methods FROM scan WHERE id = 1", null).use { c ->
            if (!c.moveToFirst()) return null
            val devices = ArrayList<DeviceInfo>()
            db.rawQuery("SELECT * FROM device ORDER BY position", null).use { d ->
                while (d.moveToNext()) devices += d.device()
            }
            return SavedScan(
                savedAt = c.getLong(0),
                range = c.stringOrNull(1),
                phase = ScanPhase.of(c.getString(2)),
                elapsedMs = c.getLong(3),
                total = c.getInt(4),
                probed = c.getInt(5),
                found = c.getInt(6),
                platform = c.stringOrNull(7),
                methods = JSONArray(c.getString(8)).strings(),
                devices = devices,
            )
        }
    }

    fun clear() {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("device", null, null)
            db.delete("scan", null, null)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    private fun Cursor.device(): DeviceInfo {
        fun s(col: String) = stringOrNull(getColumnIndexOrThrow(col))
        fun i(col: String) = getColumnIndexOrThrow(col).let { if (isNull(it)) null else getInt(it) }
        val names = JSONArray(s("names") ?: "[]").let { a ->
            (0 until a.length()).map { a.getJSONObject(it).let { o -> HostName(o.getString("name"), o.getString("source")) } }
        }
        return DeviceInfo(
            ip = s("ip")!!,
            reachability = Reachability.of(s("reachability")),
            method = s("method"),
            rttMs = i("rtt_ms"),
            hostname = s("hostname"),
            hostnameSource = s("hostname_source"),
            names = names,
            mac = s("mac"),
            macSource = s("mac_source"),
            manufacturer = s("manufacturer"),
            manufacturerNote = s("manufacturer_note"),
            services = JSONArray(s("services") ?: "[]").strings(),
            isGateway = i("is_gateway") == 1,
            isSelf = i("is_self") == 1,
            lastSeen = getLong(getColumnIndexOrThrow("last_seen")),
        )
    }

    private fun Cursor.stringOrNull(i: Int): String? = if (isNull(i)) null else getString(i)

    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }

    companion object {
        const val DB_NAME = "netadmin.db"
        const val DB_VERSION = 1
    }
}
