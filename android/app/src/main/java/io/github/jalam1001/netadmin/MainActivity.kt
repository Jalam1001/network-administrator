package io.github.jalam1001.netadmin

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.jalam1001.netadmin.ui.DiscoveryActions
import io.github.jalam1001.netadmin.ui.NetAdminApp
import io.github.jalam1001.netadmin.ui.NetAdminTheme

/** The only activity. Everything on screen is Jetpack Compose; there is no WebView. */
class MainActivity : ComponentActivity() {
    private val vm: DiscoveryViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            NetAdminTheme {
                val dashboard by vm.dashboard.collectAsStateWithLifecycle()
                val discovery by vm.ui.collectAsStateWithLifecycle()
                val actions = remember {
                    object : DiscoveryActions {
                        override fun setRange(text: String) = vm.setRange(text)
                        override fun setAuthorized(value: Boolean) = vm.setAuthorized(value)
                        override fun start() = vm.startScan()
                        override fun stop() = vm.stopScan()
                        override fun refresh() = vm.refresh()
                        override fun clearSaved() = vm.clearSaved()
                    }
                }
                NetAdminApp(BuildConfig.VERSION_NAME, dashboard, discovery, actions)
            }
        }
    }
}
