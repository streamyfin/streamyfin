package expo.modules.systemlog

import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SystemLogModule : Module() {
  companion object {
    private const val TAG = "Streamyfin"
  }

  override fun definition() = ModuleDefinition {
    Name("SystemLog")

    Function("write") { level: String, message: String ->
      when (level) {
        "ERROR" -> Log.e(TAG, message)
        "WARN" -> Log.w(TAG, message)
        "DEBUG" -> Log.d(TAG, message)
        else -> Log.i(TAG, message)
      }
    }
  }
}
