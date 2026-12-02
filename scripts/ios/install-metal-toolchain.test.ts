import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(__dirname, "install-metal-toolchain.sh");

interface Machine {
  os?: string;
  /** Whether `metal` runs before anything is downloaded. */
  installed: boolean;
  /** Whether `xcodebuild -downloadComponent MetalToolchain` makes it run. */
  downloadInstalls?: boolean;
}

/**
 * Runs the script on PATH stubs for uname, xcrun and xcodebuild. The xcrun stub
 * mirrors Xcode with the toolchain missing: `--find metal` still answers with the
 * stub binary's path, only running `metal` fails.
 */
const run = ({
  os = "Darwin",
  installed,
  downloadInstalls = true,
}: Machine) => {
  const dir = mkdtempSync(join(tmpdir(), "metal-toolchain-"));
  const log = join(dir, "calls.log");
  const marker = join(dir, "installed");
  if (installed) writeFileSync(marker, "");

  const stub = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(
      path,
      `#!/bin/bash\necho "${name} $*" >> "${log}"\n${body}\n`,
    );
    chmodSync(path, 0o755);
  };
  stub("uname", `echo ${os}`);
  stub(
    "xcrun",
    `if [[ "$*" == *"--find metal"* ]]; then echo /Xcode/usr/bin/metal; exit 0; fi
if [[ "$*" == *"metal"* ]]; then
  if [ -e "${marker}" ]; then echo "Apple metal version 1"; exit 0; fi
  echo "error: cannot execute tool 'metal' due to missing Metal Toolchain" >&2; exit 1
fi
exit 1`,
  );
  stub("xcodebuild", downloadInstalls ? `touch "${marker}"` : "exit 0");

  const result = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    // The stubs come first and shadow the real uname, xcrun and xcodebuild.
    env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
  rmSync(dir, { recursive: true, force: true });
  return {
    status: result.status,
    calls,
    output: result.stdout + result.stderr,
  };
};

describe("install-metal-toolchain.sh", () => {
  // The script used to trust `xcrun --find metal`, which finds Xcode's stub
  // even with the toolchain missing, so on a fresh Mac it never downloaded it.
  it("downloads the toolchain when metal is found but cannot run", () => {
    const { status, calls } = run({ installed: false });

    expect(calls).toContain("xcodebuild -downloadComponent MetalToolchain");
    expect(status).toBe(0);
  });

  it("downloads nothing when metal already runs", () => {
    const { status, calls } = run({ installed: true });

    expect(calls).not.toContain("xcodebuild");
    expect(status).toBe(0);
  });

  it("fails when metal still cannot run after the download", () => {
    const { status, output } = run({
      installed: false,
      downloadInstalls: false,
    });

    expect(status).not.toBe(0);
    expect(output).toContain("missing Metal Toolchain");
  });

  it("does nothing off macOS", () => {
    const { status, calls } = run({ os: "Linux", installed: false });

    expect(calls).not.toMatch(/xcrun|xcodebuild/);
    expect(status).toBe(0);
  });
});
