import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The audio session is the shared AVAudioSession, and every call on it is a
// synchronous round trip to the audio server. Made on the main thread those
// calls hung the app for 2 to 8 seconds (Sentry REACT-NATIVE-G7, E0, DZ, J4,
// 3G), so they all live in PlayerAudioSession, on its own queue. Nothing here
// can run the player; what it pins is that the calls stay where they are.
const iosDir = join(__dirname, "../ios");
const swiftSources = (readdirSync(iosDir, { recursive: true }) as string[])
  .filter((file) => file.endsWith(".swift"))
  .map((file) => ({ file, source: readFileSync(join(iosDir, file), "utf8") }));
const sourceOf = (name: string) =>
  swiftSources.find(({ file }) => file === name)?.source ?? "";
const section = (source: string, start: string, end: string) =>
  source.split(start, 2)[1]?.split(end, 1)[0] ?? "";

// Comments quote the code they explain, so the specs that look for a word
// (guard, return, var) read the source without them. Strings are matched first
// and kept: an address holds a "//". Swift block comments nest, once here.
const withoutComments = (source: string) =>
  source.replace(
    /("(?:\\.|[^"\\\n])*")|\/\/.*$|\/\*(?:\/\*[\s\S]*?\*\/|[\s\S])*?\*\//gm,
    (_, string?: string) => string ?? "",
  );

const rendererSource = withoutComments(sourceOf("MPVLayerRenderer.swift"));
const engineSource = withoutComments(sourceOf("PlayerEngine.swift"));
const sessionSource = withoutComments(sourceOf("PlayerAudioSession.swift"));
const audioEngineSource = withoutComments(
  sourceOf(join("Audio", "AudioEngine.swift")),
);

describe("withoutComments", () => {
  test.each([
    ["a(); // b()\nc()", "a(); \nc()"],
    ["a() /* b()\n c() */ d()", "a()  d()"],
    ["a() /* b() /* c() */ d() */ e()", "a()  e()"],
    ['open("https://x/*y") // z', 'open("https://x/*y") '],
    ['log("\\"// kept") /* z */', 'log("\\"// kept") '],
  ])("%j", (source, code) => {
    expect(withoutComments(source)).toBe(code);
  });
});

describe("iOS audio session", () => {
  test("only PlayerAudioSession changes the session", () => {
    const offenders = swiftSources
      .filter(({ file }) => file !== "PlayerAudioSession.swift")
      .filter(({ source }) => /\.(setActive|setCategory)\(/.test(source))
      .map(({ file }) => file);

    expect(offenders).toEqual([]);
  });

  // Other audio code in the process shares the session and can deactivate it
  // with no notification: expo-audio does, 100 ms after its last player
  // pauses. Pausing and resuming is what brings the audio back, so play() has
  // to reach the session every time, not only the first. The first version of
  // this change remembered that the session "was" applied and lost exactly
  // that, so the specs below cover each place such a shortcut could go: the
  // call in play(), the engine's helper, and PlayerAudioSession itself.
  test("play() asks for the session every time, ahead of the unpause", () => {
    const play = section(engineSource, "\tfunc play() {", "\n\t}\n");

    expect(play).toMatch(
      /^\s*activateAudioSession\(\)\s*resumePlayback\(\)\s*$/,
    );
  });

  // The renderer's load block waits for the requests made so far, so this one
  // has to be queued before the load or mpv opens its audio output against
  // whatever category the last player left behind.
  test("loadVideo() asks for the session before it queues the load", () => {
    const loadVideo = section(engineSource, "\tfunc loadVideo(", "\n\t}\n");

    expect(loadVideo).toMatch(
      /if config\.autoplay \{\s*activateAudioSession\(\)\s*\}\s*renderer\?\.load\(/,
    );
  });

  // A play() or an mpv callback can still arrive once the player has closed.
  // An activation queued behind the teardown would take the session back
  // with no player left to give it up. The other reason to skip a request is
  // an engine without background playback (the subtitle preview), which never
  // takes the session at all. Any further condition here is the "already
  // applied" flag again.
  test("a shutdown or no background playback are the only reasons to skip the session", () => {
    expect(engineSource.split("audioSession.activate(")).toHaveLength(2);

    const helper = section(
      engineSource,
      "\tprivate func activateAudioSession(",
      "\n\t}\n",
    );

    expect(helper).toMatch(
      /^[^\n]*\{\s*guard !isShutDown else \{ return \}\s*guard backgroundPlayback else \{\s*#if os\(tvOS\)\s*audioSession\.leaveToMpv\(\)\s*#endif\s*completion\?\(\)\s*return\s*\}\s*tookMediaSession = true\s*audioSession\.activate\(completion: completion\)\s*$/,
    );
  });

  // The Apple TV player screen has no background playback, so mpv sets the
  // session up and gives it back. It leaves alone a playback session in another
  // mode, taking it for the app's own, and the theme music leaves one like that.
  test("a session another player left in playback is handed to mpv in its own mode", () => {
    const leave = section(sessionSource, "\tfunc leaveToMpv(", "\n\t}\n");

    expect(leave).toMatch(/^[^\n]*\{\s*queue\.async \{/);
    // Any other category is one mpv replaces by itself.
    expect(leave).toMatch(/guard session\.category == \.playback/);
    expect(leave).toMatch(
      /setCategory\(\.playback, mode: \.moviePlayback, options: \[\.mixWithOthers\]\)/,
    );
    // mpv activates it, once its audio output opens.
    expect(leave).not.toMatch(/setActive/);
  });

  test("PlayerAudioSession applies every request it is given", () => {
    const activate = section(sessionSource, "\tfunc activate(", "\n\t}\n");

    // What it remembers says who may tear down. An activation only writes it.
    const wrapper = section(
      sessionSource,
      "final class PlayerAudioSession {",
      "\n}\n",
    );
    expect(wrapper.match(/\bvar \w+/g)).toEqual(["var holder"]);
    expect(activate.match(/holder\S*/g)).toEqual(["holder.take(for:"]);

    // Straight onto the queue, with no way out before the session calls.
    expect(activate).toMatch(/^[^\n]*\{\s*queue\.async \{/);
    expect(activate).not.toMatch(/\b(guard|return)\b/);
    expect(activate).toMatch(
      /try session\.setCategory\([\s\S]*?try session\.setActive\(true\)/,
    );
  });

  // The movie mode's signal processing all but cancels the volume on wired
  // headphones: on an iPhone 13 mini (iOS 27.2.1) with EarPods the system
  // volume went from 5 to 100 % and the sound stayed about as loud.
  test("only a video on tvOS plays in the movie mode", () => {
    const mode = section(
      sessionSource,
      "\tprivate static func mode(for purpose: Purpose) -> AVAudioSession.Mode {",
      "\n\t}\n",
    );

    expect(mode).toMatch(
      /case \.video:\s*#if os\(tvOS\)\s*return \.moviePlayback\s*#else\s*return \.default\s*#endif\s*case /,
    );
    expect(mode).toMatch(/case \.music: return \.default\s/);
    expect(mode).toMatch(/case \.spokenAudio: return \.spokenAudio\s/);
    // leaveToMpv() names it too, and only the tvOS branch above calls that.
    const leave = section(sessionSource, "\tfunc leaveToMpv(", "\n\t}\n");
    expect(
      sessionSource.replace(leave, "").match(/\.moviePlayback/g),
    ).toHaveLength(1);
    expect(
      swiftSources.flatMap(
        ({ source }) => withoutComments(source).match(/\.leaveToMpv\(/g) ?? [],
      ),
    ).toHaveLength(1);
    expect(sessionSource).toMatch(
      /setCategory\(\.playback, mode: Self\.mode\(for: purpose\), policy: \.longFormAudio/,
    );
  });

  // mpv sets the movie mode and mixing when it opens its audio output and does
  // not find a session the app configured (before MPVKit 1.1.1-av1, each time).
  // A file that swaps in at another sample rate reopens it without "current-ao"
  // changing, so only the event mpv sends for it will do.
  test("the session is applied again whenever mpv reopens its audio output", () => {
    const reconfig = section(
      rendererSource,
      "case MPV_EVENT_AUDIO_RECONFIG:",
      "case MPV_EVENT_",
    );
    const notify = section(
      rendererSource,
      "    private func notifyAudioOutputOpened() {",
      "\n    }\n",
    );

    // Both whole: an output with a name always reaches the delegate.
    expect(reconfig).toMatch(/^\s*notifyAudioOutputOpened\(\)\s*$/);
    expect(notify).toMatch(
      /^\s*guard let handle = mpv,\s*let aoName = getStringProperty\(handle: handle, name: "current-ao"\) else \{ return \}\s*print\("[^"\n]*"\)\s*DispatchQueue\.main\.async \{ \[weak self\] in\s*guard let self else \{ return \}\s*self\.delegate\?\.renderer\(self, didSelectAudioOutput: aoName\)\s*\}\s*$/,
    );
    // An observed property is followed by its format, a read one is not.
    expect(rendererSource).not.toMatch(/"current-ao"\s*,/);
  });

  // mpv sends the same event when a filter changes (dialogue boost) and the
  // output stays open. On a paused video that took the session back, and
  // stopped the app that was playing. play() asks for it again anyway.
  test("the video engine takes the session back only while play is asked", () => {
    const didSelect = section(
      engineSource,
      "\tfunc renderer(_: MPVLayerRenderer, didSelectAudioOutput ",
      "\n\t}\n",
    );

    expect(didSelect).toMatch(
      /^[^\n]*\{\s*print\("[^"\n]*"\)\s*guard intendedPlayState else \{ return \}\s*activateAudioSession \{ \[weak self\] in\s*guard let self, !self\.isShutDown else \{ return \}\s*self\.syncNowPlaying\(isPlaying: self\.intendedPlayState\)\s*\}\s*$/,
    );
  });

  test("the session is settled before mpv is told to load", () => {
    const load = section(
      rendererSource,
      "    func load(",
      "    func applyPreset(",
    );

    expect(load).toMatch(/waitForPendingChanges\(\)[\s\S]*"loadfile"/);
  });

  test("the session is settled before mpv is unpaused", () => {
    const play = section(
      rendererSource,
      "    func play() {",
      "    func pausePlayback() {",
    );

    expect(play).toMatch(
      /waitForPendingChanges\(\)[\s\S]*setProperty\(name: "pause", value: "no"\)/,
    );
  });

  // When mpv opens its audiounit output and does not find a session the app
  // configured, it sets up its own: playback with MixWithOthers, in
  // moviePlayback mode (MPVKit's 0102-ao-keep-the-host-audio-session patch;
  // before 1.1.1-av1 it did so every time). A mixable session never makes the
  // app the Now Playing app. At the first start after a launch, a headset
  // press then went to the app that played before, and both played at once
  // (#442). A book started after a stop and paused in the app left no player
  // on the lock screen. The engine applied its session before the load only,
  // and the output undid it. Taken back only while play is asked, so a load
  // that stays paused does not stop other apps. Not waited on: the output is
  // already open, and the engine queue carries the lock screen's commands.
  test("the audio engine takes the session back when mpv reconfigures its audio while playing", () => {
    const reconfig = section(
      audioEngineSource,
      "case MPV_EVENT_AUDIO_RECONFIG:",
      "\n\t\tcase ",
    );

    expect(reconfig).toMatch(/guard core\.playWhenReady else \{ return \}/);
    expect(reconfig).toMatch(/PlayerAudioSession\.shared\.activate\(for: /);
    expect(reconfig).not.toMatch(/waitForPendingChanges/);
  });

  // The engine's queue can wait on a TLS handshake while a video starts. The
  // stop behind it then cut the video's sound and cleared its lock screen.
  // tests/native/PlayerAudioSessionTests.swift runs the rule; this pins that
  // the engine says who is stopping.
  test("the audio engine's stop names itself, so that a video keeps what it took", () => {
    const stop = section(audioEngineSource, "\tfunc stop() {", "\n\t}\n");

    expect(stop).toMatch(/cleanupRemoteCommands\(for: purpose\)/);
    expect(stop).toMatch(/\.clear\(for: purpose\)/);
    expect(stop).toMatch(/\.tearDown\(for: purpose\)/);
  });

  // Taken after the handshake, the lock screen was the video's by then: the
  // stop behind it cleared the film's title and buttons as its own.
  test("the audio engine takes the lock screen before it waits for the server", () => {
    const load = section(audioEngineSource, "\tfunc load(", "\n\t}\n");
    const setUp = load.indexOf("setUpRemoteCommands()");

    expect(setUp).toBeGreaterThan(-1);
    expect(setUp).toBeLessThan(load.indexOf("open(handle"));
  });

  // Active, the session stops the other apps' sound: a queue moved while
  // paused did so without playing anything. play() asks for it by itself.
  test("a load that stays paused leaves the other apps' sound alone", () => {
    const load = section(audioEngineSource, "\tfunc load(", "\n\t}\n");
    const setPaused = section(
      audioEngineSource,
      "\tfunc setPaused(",
      "\n\t}\n",
    );

    expect(load.match(/activateSession\(\)/g)).toHaveLength(1);
    expect(load).toMatch(/if !paused \{ activateSession\(\) \}/);
    expect(setPaused).toMatch(/if !paused \{ activateSession\(\) \}/);
  });

  // A video that takes over from music kept the album's cover when it had no
  // poster, or one that failed to load.
  test("the lock screen drops a cover whose address is no longer the one shown", () => {
    const setMetadata = section(
      withoutComments(sourceOf("MPVNowPlayingManager.swift")),
      "    func setMetadata(",
      "\n    }\n",
    );

    expect(setMetadata).toMatch(
      /if artworkUrl != self\.artworkUrl \{ cachedArtwork = nil \}/,
    );
    expect(setMetadata).toMatch(/self\.artworkUrl == urlString/);
  });

  test("new remote controls never take the lock screen from a video", () => {
    const refresh = section(
      audioEngineSource,
      "\tfunc setRemoteControls(",
      "\n\t}\n",
    );
    const setUp = section(
      audioEngineSource,
      "\tprivate func setUpRemoteCommands(",
      "\n\t}\n",
    );

    expect(refresh).toMatch(/setUpRemoteCommands\(takingOver: false\)/);
    expect(setUp).toMatch(
      /guard takingOver \|\| manager\.belongs\(to: purpose\) else \{ return \}\s*manager\.cleanup/,
    );
  });

  test("the route log reads the session off the main thread", () => {
    const logAudioRoute = section(
      rendererSource,
      "    private func logAudioRoute(_ reason: String) {",
      "\n    }\n",
    );

    expect(logAudioRoute.trimStart()).toMatch(
      /^Self\.audioRouteLogQueue\.async \{/,
    );
  });
});
