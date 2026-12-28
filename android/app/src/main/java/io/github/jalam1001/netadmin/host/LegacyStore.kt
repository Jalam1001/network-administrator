package io.github.jalam1001.netadmin.host

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reads the last scan v0.3.0 saved in SQLite (netadmin.db), so it is still
 * shown after the update to v0.4.0. Read only: the web layer keeps results
 * from now on, and the core converts this record (scan.importV030).
 */
object LegacyStore {
    private const val DB_NAME = "netadmin.db"

    fun read(context: Context): JSONObject? {
        val file = context.getDatabasePath(DB_NAME)
        if (!file.exists()) return null
        return try {
            SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY).use { db -> read(db) }
        } catch (_: Exception) {
            null // no tables (never scanned) or unreadable: nothing to carry over
        }
    }

    private fun read(db: SQLiteDatabase): JSONObject? {
        db.rawQuery("SELECT saved_at, range_text, phase, elapsed_ms, total, probed, found, platform, methods FROM scan WHERE id = 1", null).use { c ->
            if (!c.moveToFirst()) return null
            val devices = JSONArray()
            db.rawQuery("SELECT * FROM device ORDER BY position", null).use { d ->
                while (d.moveToNext()) devices.put(device(d))
            }
            return JSONObject()
                .put("savedAt", c.getLong(0))
                .put("range", c.str(1))
                .put("phase", c.getString(2))
                .put("elapsedMs", c.getLong(3))
                .put("total", c.getInt(4))
                .put("probed", c.getInt(5))
                .put("found", c.getInt(6))
                .put("platform", c.str(7))
                .put("methods", JSONArray(c.getString(8)))
                .put("devices", devices)
        }
    }

    private fun device(c: Cursor): JSONObject {
        fun s(col: String): Any = c.getColumnIndexOrThrow(col).let { if (c.isNull(it)) JSONObject.NULL else c.getString(it) }
        fun i(col: String): Any = c.getColumnIndexOrThrow(col).let { if (c.isNull(it)) JSONObject.NULL else c.getLong(it) }
        return JSONObject()
            .put("ip", s("ip"))
            .put("reachability", s("reachability"))
            .put("method", s("method"))
            .put("rttMs", i("rtt_ms"))
            .put("hostname", s("hostname"))
            .put("hostnameSource", s("hostname_source"))
            .put("names", JSONArray(c.getString(c.getColumnIndexOrThrow("names"))))
            .put("mac", s("mac"))
            .put("macSource", s("mac_source"))
            .put("manufacturer", s("manufacturer"))
            .put("manufacturerNote", s("manufacturer_note"))
            .put("services", JSONArray(c.getString(c.getColumnIndexOrThrow("services"))))
            .put("isGateway", c.getInt(c.getColumnIndexOrThrow("is_gateway")) == 1)
            .put("isSelf", c.getInt(c.getColumnIndexOrThrow("is_self")) == 1)
            .put("lastSeen", c.getLong(c.getColumnIndexOrThrow("last_seen")))
    }

    private fun Cursor.str(i: Int): Any = if (isNull(i)) JSONObject.NULL else getString(i)
}
