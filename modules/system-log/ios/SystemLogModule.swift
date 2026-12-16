import ExpoModulesCore
import os

public class SystemLogModule: Module {
  // The text is already redacted by the app log, the same text Settings → Logs
  // exports, so it is logged public: private would show "<private>" off a
  // device that is not attached to a debugger.
  private let logger = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "streamyfin",
    category: "app"
  )

  public func definition() -> ModuleDefinition {
    Name("SystemLog")

    Function("write") { (level: String, message: String) in
      // .notice is persisted, so `log collect` finds it afterwards; .info and
      // .debug are kept in memory only, so DEBUG entries go through .notice too.
      switch level {
      case "ERROR":
        self.logger.error("\(message, privacy: .public)")
      default:
        self.logger.notice("\(message, privacy: .public)")
      }
    }
  }
}
