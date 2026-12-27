import Foundation

/// The port the hub installs: the Cast one, when this build has Cast, and the Play On one, as one list of devices
/// with one session at a time. A device's kind routes to its port; asked for the other kind while one holds a
/// session, that session ends first, with the events of a switch (RemoteTargetMachine). Main thread only.
final class CombinedTargetPort: TargetPort {
  private let cast: TargetPort?
  private let playOn: TargetPort
  private let schedule: (Double, @escaping () -> Void) -> (() -> Void)
  private var events: TargetPortEvents?
  // The device a port may have a session on: the last asked, or the last a session named. It can outlive that
  // session, which costs nothing: a port without one answers a disconnect with an end.
  private var held: TargetDevice?
  // While the held session ends for the other kind, the device that starts after it.
  private var leaving = false
  private var next: TargetDevice?
  private var cancelWait: (() -> Void)?

  init(cast: TargetPort?, playOn: TargetPort, schedule: @escaping (Double, @escaping () -> Void) -> (() -> Void)) {
    self.cast = cast
    self.playOn = playOn
    self.schedule = schedule
  }

  func start(events: TargetPortEvents) {
    self.events = events
    cast?.start(events: KindEvents(self, playOn: false))
    playOn.start(events: KindEvents(self, playOn: true))
  }

  func stop() {
    finishLeaving()
    next = nil
    held = nil
    cast?.stop()
    playOn.stop()
    events = nil
  }

  func devices() -> [TargetDevice] {
    (cast?.devices() ?? []) + playOn.devices()
  }

  func startDiscovery() {
    cast?.startDiscovery()
    playOn.startDiscovery()
  }

  func stopDiscovery() {
    cast?.stopDiscovery()
    playOn.stopDiscovery()
  }

  func connect(_ device: TargetDevice) {
    // Whatever is asked while a session ends, the last request starts after it, the one being left included.
    if leaving {
      next = device
      return
    }
    if let held, held.kind != device.kind {
      next = device
      leave(held)
      return
    }
    held = device
    port(of: device)?.connect(device)
  }

  func disconnect(stopPlayback: Bool) {
    // That session's end is on its way already.
    if leaving {
      next = nil
      return
    }
    guard let held, let port = port(of: held) else {
      events?.sessionEvent("ended", device: nil, error: nil)
      return
    }
    port.disconnect(stopPlayback: stopPlayback)
  }

  func setVolume(_ level: Double) {
    held.flatMap(port(of:))?.setVolume(level)
  }

  func setMuted(_ muted: Bool) {
    held.flatMap(port(of:))?.setMuted(muted)
  }

  func receiverStopReported(deviceId: String) {
    cast?.receiverStopReported(deviceId: deviceId)
  }

  private func port(of device: TargetDevice) -> TargetPort? {
    device.kind == RemoteTarget.kindPlayOn ? playOn : cast
  }

  private func leave(_ device: TargetDevice) {
    leaving = true
    cancelWait = schedule(RemoteTargetConstants.sessionEndWaitMs + RemoteTargetConstants.receiverStopWaitMs) { [weak self] in
      self?.giveUpLeaving(GoogleCastTargetPort.endNeverCame)
    }
    // A Cast receiver is stopped, as on a Cast switch; a Jellyfin device goes on playing.
    port(of: device)?.disconnect(stopPlayback: device.kind != RemoteTarget.kindPlayOn)
  }

  private func finishLeaving() {
    leaving = false
    cancelWait?()
    cancelWait = nil
  }

  // The session stays: the device asked for cannot start.
  private func giveUpLeaving(_ error: String) {
    finishLeaving()
    guard let asked = next else { return }
    next = nil
    events?.sessionEvent("startFailed", device: asked, error: error)
  }

  fileprivate func sessionEvent(playOn isPlayOn: Bool, _ event: String, device: TargetDevice?, error: String?, code: Int?) {
    let fromHeld = held.map { ($0.kind == RemoteTarget.kindPlayOn) == isPlayOn } ?? false
    if leaving && fromHeld {
      if event == "endRefused" { return giveUpLeaving(GoogleCastTargetPort.endRefused) }
      // An end with no device is the session being left: unnamed, it would end the device asked for instead.
      events?.sessionEvent(event, device: device ?? held, error: error, code: code)
      guard event == "ended" || event == "startFailed" else { return }
      finishLeaving()
      held = nil
      if let asked = next {
        next = nil
        held = asked
        port(of: asked)?.connectAfterEnd(asked)
      }
      return
    }
    // A session a port reports on its own (one the Cast SDK resumed) is the held one from now on.
    if let device, ["starting", "started", "resuming", "resumed"].contains(event) { held = device }
    events?.sessionEvent(event, device: device, error: error, code: code)
  }

  fileprivate func volumeChanged(playOn isPlayOn: Bool, level: Double, muted: Bool) {
    guard let held, (held.kind == RemoteTarget.kindPlayOn) == isPlayOn else { return }
    events?.volumeChanged(level: level, muted: muted)
  }

  fileprivate func devicesChanged() {
    events?.devicesChanged(devices())
  }

  fileprivate func receiverStopping(_ device: TargetDevice) {
    events?.receiverStopping(device)
  }
}

/// What one of the two ports says, so that the combined one knows which spoke.
private final class KindEvents: TargetPortEvents {
  private weak var combined: CombinedTargetPort?
  private let playOn: Bool

  init(_ combined: CombinedTargetPort, playOn: Bool) {
    self.combined = combined
    self.playOn = playOn
  }

  func sessionEvent(_ event: String, device: TargetDevice?, error: String?) {
    sessionEvent(event, device: device, error: error, code: nil)
  }

  func sessionEvent(_ event: String, device: TargetDevice?, error: String?, code: Int?) {
    combined?.sessionEvent(playOn: playOn, event, device: device, error: error, code: code)
  }

  func devicesChanged(_ devices: [TargetDevice]) { combined?.devicesChanged() }

  func volumeChanged(level: Double, muted: Bool) {
    combined?.volumeChanged(playOn: playOn, level: level, muted: muted)
  }

  func receiverStopping(_ device: TargetDevice) { combined?.receiverStopping(device) }
}
