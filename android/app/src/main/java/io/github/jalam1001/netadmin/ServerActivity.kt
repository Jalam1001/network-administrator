package io.github.jalam1001.netadmin

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast

/**
 * The "Network Administrator Server" icon. One tap starts the local server
 * ([AgentService]) and closes again; nothing to type. On Android 13 and later
 * it asks once to show notifications, because the running server's
 * notification (with Stop) needs that permission. The server runs either way.
 */
class ServerActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            && savedInstanceState == null && !getPreferences(MODE_PRIVATE).getBoolean("asked", false)) {
            getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply()
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        } else {
            startServer()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        startServer()
    }

    private fun startServer() {
        AgentService.start(this)
        Toast.makeText(this, "Network Administrator Server started. Open the web app in your browser.", Toast.LENGTH_LONG).show()
        finish()
    }
}
