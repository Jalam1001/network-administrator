package io.github.jalam1001.netadmin

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import io.github.jalam1001.netadmin.host.ActionRunner
import io.github.jalam1001.netadmin.host.AgentServer
import java.io.IOException

/**
 * Network Administrator Server: the local server for a browser on this
 * phone. It serves the same interface as the Node agent on 127.0.0.1:47123
 * with the app's own network code, so the web app opened in Chrome scans
 * like the app does. It runs as a foreground service with a notification
 * (Android requires one for work that continues in the background); Stop on
 * the notification ends it.
 */
class AgentService : Service() {
    companion object {
        const val ACTION_STOP = "io.github.jalam1001.netadmin.STOP_SERVER"
        private const val CHANNEL = "server"
        private const val NOTE_ID = 47123
        @Volatile var running = false
            private set
        @Volatile var lastError: String? = null
            private set

        fun start(ctx: Context) {
            val i = Intent(ctx, AgentService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.startService(Intent(ctx, AgentService::class.java).setAction(ACTION_STOP))
        }
    }

    private var runner: ActionRunner? = null
    private var server: AgentServer? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            shutdown()
            stopSelf()
            return START_NOT_STICKY
        }
        val r = runner ?: ActionRunner(this).also { runner = it }
        val s = server ?: AgentServer(r, BuildConfig.VERSION_NAME).also { server = it }
        val text = try {
            s.start()
            lastError = null
            running = true
            "Running on this phone. Open the web app in your browser; it connects by itself."
        } catch (e: IOException) {
            lastError = "Port ${AgentServer.DEFAULT_PORT} is already in use on this phone (is the local agent running in Termux?)."
            running = false
            lastError!!
        }
        Log.i("NetAdminServer", "start: $text")
        val note = notification(text)
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTE_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(NOTE_ID, note)
        if (!running) stopSelf()
        return START_NOT_STICKY
    }

    private fun notification(text: String): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Network Administrator Server", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown while the server for the web app is running"
            })
        }
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val stop = PendingIntent.getService(this, 1, Intent(this, AgentService::class.java).setAction(ACTION_STOP), flags)
        val open = PendingIntent.getActivity(this, 2, Intent(this, MainActivity::class.java), flags)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
        return b.setSmallIcon(R.drawable.ic_server)
            .setContentTitle("Network Administrator Server")
            .setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }

    private fun shutdown() {
        server?.stop()
        server = null
        runner?.close()
        runner = null
        running = false
        Log.i("NetAdminServer", "stopped")
    }

    override fun onDestroy() {
        shutdown()
        super.onDestroy()
    }
}
