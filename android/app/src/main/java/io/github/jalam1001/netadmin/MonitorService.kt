package io.github.jalam1001.netadmin

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import io.github.jalam1001.netadmin.host.ActionRunner
import io.github.jalam1001.netadmin.host.MonitorStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Service Monitoring (v0.9.0): checks the services the user added, on their
 * schedules, with the app closed. It runs as a foreground service with its
 * own notification ("Monitoring 6 services, 1 down", with Stop), and posts an
 * alert when a service goes down or comes back, as each service's Notify
 * setting says.
 *
 * Timing: a timer while the phone is awake, and an alarm
 * (setAndAllowWhileIdle) for when it sleeps. With the screen off for a long
 * time Android's Doze lets such alarms through only every 9 minutes or so,
 * whatever the interval chosen; docs/SERVICES.md has the measured numbers.
 * No exact alarms, which need a permission the user grants in Settings.
 *
 * Each check replays the action the WASM core planned and judges the answer
 * with the core's rule ([MonitorStore.judge]). Every action still goes
 * through [ActionRunner] and its [io.github.jalam1001.netadmin.host.Rules]:
 * local addresses only.
 */
class MonitorService : Service() {
    companion object {
        const val ACTION_STOP = "io.github.jalam1001.netadmin.STOP_MONITOR"
        const val ACTION_ALARM = "io.github.jalam1001.netadmin.MONITOR_ALARM"
        private const val CHANNEL_ONGOING = "monitor"
        private const val CHANNEL_ALERTS = "monitor-alerts"
        private const val NOTE_ID = 47125
        private const val TAG = "NetAdmin"
        @Volatile private var live: MonitorService? = null
        @Volatile private var storeRef: MonitorStore? = null
        /** The app's screen, told after each round so it can redraw. */
        val listeners = CopyOnWriteArraySet<() -> Unit>()

        fun store(ctx: Context): MonitorStore = storeRef ?: synchronized(this) {
            storeRef ?: MonitorStore(object : MonitorStore.Io {
                val f = File(ctx.applicationContext.filesDir, "monitor.json")
                override fun load(): String? = if (f.exists()) f.readText() else null
                override fun save(text: String) {
                    val tmp = File(f.parentFile, "monitor.json.tmp")
                    tmp.writeText(text)
                    if (!tmp.renameTo(f)) { f.writeText(text); tmp.delete() }
                }
            }).also { storeRef = it }
        }

        val isRunning get() = live != null

        fun start(ctx: Context) {
            store(ctx).setRunning(true, System.currentTimeMillis())
            val i = Intent(ctx, MonitorService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            store(ctx).setRunning(false, System.currentTimeMillis())
            val s = live ?: return
            s.exec.execute { s.mainHandler.post { s.shutdown() } }
        }

        /**
         * The screen's calls (the app's bridge, and paired browsers through the
         * phone server): state, save, delete, pause, pauseAll, start, stop, checkNow.
         */
        fun handle(ctx: Context, req: JSONObject): JSONObject {
            val st = store(ctx)
            val now = System.currentTimeMillis()
            val out = when (req.optString("op")) {
                "state" -> st.snapshot().put("ok", true).put("active", isRunning)
                "save" -> st.save(req, now).also { if (it.optBoolean("ok")) kick(ctx, setOf(it.optString("id"))) }
                "delete" -> st.delete(req.optString("id"))
                "pause" -> st.pause(req.optString("id"), req.optBoolean("paused")).also { if (!req.optBoolean("paused")) kick(ctx, setOf(req.optString("id"))) }
                "pauseAll" -> st.pause(null, req.optBoolean("paused"))
                "start" -> { start(ctx); JSONObject().put("ok", true) }
                "stop" -> { stop(ctx); JSONObject().put("ok", true) }
                "checkNow" -> {
                    val ids = req.optJSONArray("ids")
                    val set = if (ids == null) emptySet() else (0 until ids.length()).map { ids.optString(it) }.toSet()
                    checkNow(ctx, set)
                }
                else -> JSONObject().put("ok", false).put("error", "unknown_op")
            }
            live?.refreshNote()
            return out
        }

        /** Check now, and wait for the answers (at most 15 s): the round runs here when monitoring is stopped. */
        private fun checkNow(ctx: Context, ids: Set<String>): JSONObject {
            val s = live
            if (s != null) s.round(ids) else Round(ctx.applicationContext, store(ctx)).let { r -> try { r.run(ids, null) } finally { r.close() } }
            return JSONObject().put("ok", true)
        }

        /** Checks a new or resumed service at once, so the screen shows it up or down
         *  straight away. With monitoring stopped this is one check, with no alert. */
        private fun kick(ctx: Context, ids: Set<String>) {
            val s = live
            if (s != null) { s.exec.execute { s.round(ids) }; return }
            val app = ctx.applicationContext
            Thread({
                val r = Round(app, store(app))
                try { r.run(ids, null) } catch (e: Exception) { Log.w(TAG, "first check failed", e) } finally { r.close() }
            }, "monitor-first-check").apply { isDaemon = true }.start()
        }
    }

    /** One round of checks: every due service at once, each with its own timeout. */
    private class Round(private val ctx: Context, private val store: MonitorStore) {
        private val runner by lazy { ActionRunner(ctx) }
        private var nextId = 1

        /** [force] null: the services that are due; empty: all; otherwise those ids. Returns when the next is due. */
        fun run(force: Set<String>?, onChange: ((MonitorStore.Change) -> Unit)?): Long? {
            val now = System.currentTimeMillis()
            val (due, next) = store.due(now, force)
            if (due.isEmpty()) return next
            Log.i(TAG, "monitor round at $now: ${due.size} of ${store.services().size} services")
            val latch = CountDownLatch(due.size)
            for (s in due) {
                val plan = s.optJSONObject("plan")
                if (plan == null) { latch.countDown(); continue }
                val id = nextId++
                val action = JSONObject(plan.optJSONObject("action")?.toString() ?: "{}").put("id", id)
                val t0 = System.nanoTime()
                val done = java.util.concurrent.atomic.AtomicBoolean(false)
                runner.run(JSONArray().put(action)) { r ->
                    if (!done.compareAndSet(false, true)) return@run
                    val wall = (System.nanoTime() - t0) / 1e6
                    val c = MonitorStore.judge(plan.optJSONObject("expect") ?: JSONObject(), r, wall).put("at", now)
                    val change = store.record(s.optString("id"), c, System.currentTimeMillis())
                    if (change != null) onChange?.invoke(change)
                    latch.countDown()
                }
            }
            latch.await(15, TimeUnit.SECONDS)
            for (f in listeners) try { f() } catch (_: Exception) {}
            return store.due(System.currentTimeMillis()).second
        }

        fun close() = runner.close()
    }

    val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    val exec = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "netadmin-monitor").apply { isDaemon = true } }
    private var timer: ScheduledFuture<*>? = null
    private var round: Round? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            store(this).setRunning(false, System.currentTimeMillis())
            shutdown()
            return START_NOT_STICKY
        }
        val st = store(this)
        if (!st.running()) st.setRunning(true, System.currentTimeMillis())
        live = this
        channels()
        val note = ongoing()
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTE_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(NOTE_ID, note)
        if (round == null) round = Round(applicationContext, st)
        // A new start, or the alarm: check what is due now.
        exec.execute { round(null) }
        return START_STICKY
    }

    /** Check what is due (or [force]), then set the timer and the alarm for the next one. */
    fun round(force: Set<String>?) {
        val r = round ?: return
        val pm = getSystemService(PowerManager::class.java)
        val wake = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "netadmin:monitor")?.apply { setReferenceCounted(false); acquire(60_000) }
        try {
            val next = r.run(force) { c -> alert(c) }
            schedule(next)
        } catch (t: Throwable) {
            Log.w(TAG, "monitor round failed", t)
            schedule(System.currentTimeMillis() + 60_000)
        } finally {
            try { wake?.release() } catch (_: Exception) {}
        }
        refreshNote()
    }

    private fun schedule(next: Long?) {
        timer?.cancel(false)
        val am = getSystemService(AlarmManager::class.java)
        val pi = PendingIntent.getBroadcast(this, 1, Intent(this, MonitorAlarm::class.java).setAction(ACTION_ALARM), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        if (next == null) { am?.cancel(pi); return }
        val delay = maxOf(1000L, next - System.currentTimeMillis())
        timer = exec.schedule({ round(null) }, delay, TimeUnit.MILLISECONDS)
        try { am?.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi) } catch (e: Exception) { Log.w(TAG, "alarm", e) }
    }

    // -------------------------------------------------------------- notifications

    private fun channels() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ONGOING, "Service Monitoring running", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while Service Monitoring checks your services, with Stop."
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ALERTS, "Service down or back up", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "When a service you monitor goes down, and when it is back."
        })
    }

    private fun builder(channel: String): Notification.Builder =
        if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, channel) else @Suppress("DEPRECATION") Notification.Builder(this)

    private fun openApp(): PendingIntent = PendingIntent.getActivity(this, 0,
        Intent(this, MainActivity::class.java).setAction(Intent.ACTION_VIEW).putExtra("route", "#/m/services").addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun ongoing(): Notification {
        val st = store(this)
        val n = st.services().count { !it.optBoolean("paused") }
        val down = st.downNames()
        val stop = PendingIntent.getService(this, 2, Intent(this, MonitorService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val title = "Monitoring ${if (n == 1) "1 service" else "$n services"}${if (down.isNotEmpty()) ", ${down.size} down" else ""}"
        val text = when {
            down.size == 1 -> "${down[0]} is down."
            down.isNotEmpty() -> "Down: ${down.joinToString(", ")}."
            n == 0 -> "No services to check. Add them in Service Monitoring."
            else -> "Every service answers."
        }
        return builder(CHANNEL_ONGOING).setSmallIcon(R.drawable.ic_stat_monitor).setContentTitle(title).setContentText(text)
            .setOngoing(true).setContentIntent(openApp())
            .addAction(Notification.Action.Builder(null, "Stop", stop).build()).build()
    }

    fun refreshNote() {
        try { getSystemService(NotificationManager::class.java).notify(NOTE_ID, ongoing()) } catch (_: Exception) {}
    }

    private fun span(ms: Long): String {
        val m = maxOf(1L, Math.round(ms / 60000.0))
        return when {
            m < 60 -> "$m min"
            m < 48 * 60 -> if (m % 60 == 0L) "${m / 60} h" else "${m / 60} h ${m % 60} min"
            else -> "${Math.round(m / 1440.0)} days"
        }
    }

    /** Short reasons, as the core words them (svc.detail); the page shows the core's own text. */
    private fun reason(s: JSONObject, c: JSONObject): String = when (c.optString("code")) {
        "timeout" -> "Timed out after ${s.optInt("timeoutS", 5)} s"
        "refused" -> "Connection refused"
        "unreachable" -> "Host unreachable"
        "closed" -> "Connected, but it sent no answer"
        "unexpected" -> if (s.optString("kind") == "ssh") "Not an SSH server" else "Not a web server's answer"
        "http-error" -> "Server error ${c.optInt("n")}"
        "no-name" -> "The server does not know ${s.optString("dnsName")}"
        "dns-error" -> "The DNS server answered with an error"
        else -> "Not checked"
    }

    private fun alert(c: MonitorStore.Change) {
        if (!c.notify) return
        val s = c.service
        val name = s.optString("name")
        val title = if (c.kind == "down") "$name is down" else "$name is back up"
        val text = if (c.kind == "down") "${reason(s, c.check)}, ${s.optInt("downAfter", 2).let { if (it == 1) "1 check" else "$it checks in a row" }}. ${s.optString("target")}"
            else "${c.downSince?.let { "Down for ${span(c.check.optLong("at") - it)}. " } ?: ""}Answered${if (c.check.isNull("ms")) "" else " in ${Math.round(c.check.optDouble("ms"))} ms"}."
        Log.i(TAG, "monitor alert: $title: $text")
        val note = builder(CHANNEL_ALERTS).setSmallIcon(R.drawable.ic_stat_monitor).setContentTitle(title).setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text)).setAutoCancel(true).setContentIntent(openApp()).build()
        try { getSystemService(NotificationManager::class.java).notify(s.optString("id").hashCode(), note) } catch (_: SecurityException) {}
    }

    fun shutdown() {
        timer?.cancel(false)
        try {
            val pi = PendingIntent.getBroadcast(this, 1, Intent(this, MonitorAlarm::class.java).setAction(ACTION_ALARM), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            getSystemService(AlarmManager::class.java)?.cancel(pi)
        } catch (_: Exception) {}
        live = null
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
        stopSelf()
        for (f in listeners) try { f() } catch (_: Exception) {}
    }

    override fun onDestroy() {
        if (live === this) live = null
        exec.shutdownNow()
        round?.close()
        super.onDestroy()
    }
}

/** The alarm for the next check while the phone sleeps: the running service checks what is due. */
class MonitorAlarm : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        Thread {
            try {
                if (MonitorService.isRunning) {
                    context.startService(Intent(context, MonitorService::class.java))
                }
            } catch (e: Exception) {
                Log.w("NetAdmin", "monitor alarm", e)
            } finally {
                pending.finish()
            }
        }.start()
    }
}
