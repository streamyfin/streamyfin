package expo.modules.networksession

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** Sets the clients up before anything makes a request: each is built once, on first use. */
class NetworkSessionPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context) = listOf(
    object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) = NetworkClients.install(application.cacheDir)
    }
  )
}
