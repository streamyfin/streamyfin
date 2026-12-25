import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  baseRefCandidates,
  changedScenarioFiles,
  currentCheckout,
  hasDependencyChanges,
  hasTrackedChanges,
  isScenarioFile,
  writeFullScope,
} from "./reassure-baseline";

// Throwaway commits: never call the developer's signer (a global
// commit.gpgsign=true would prompt for a passphrase or fail the commit).
const NO_SIGN = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@t",
  "-c",
  "commit.gpgsign=false",
];

describe("isScenarioFile", () => {
  it.each([
    "components/home/Home.tv.perf-test.tsx",
    "utils/queryPersistence.perf-test.ts",
    "test-utils/serverImage.tsx",
    "jest.perf.config.js",
  ])("copies %s onto the base", (file) => {
    expect(isScenarioFile(file)).toBe(true);
  });

  it.each([
    "components/home/Home.tv.tsx",
    "components/home/Home.tv.test.tsx",
    "docs/conventions/performance.md",
    "jest.config.js",
    "nested/jest.perf.config.js",
  ])("leaves %s to the base", (file) => {
    expect(isScenarioFile(file)).toBe(false);
  });
});

describe("baseRefCandidates", () => {
  it("looks on upstream before origin, then locally", () => {
    expect(baseRefCandidates("develop", ["origin", "upstream"])).toEqual([
      "upstream/develop",
      "origin/develop",
      "develop",
    ]);
  });

  it("skips a remote the clone does not have", () => {
    expect(baseRefCandidates("perf/tv-home", ["origin"])).toEqual([
      "origin/perf/tv-home",
      "perf/tv-home",
    ]);
  });
});

describe("currentCheckout", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "reassure-baseline-"));
    git("init", "-q", "-b", "feature");
    git(...NO_SIGN, "commit", "-q", "--allow-empty", "-m", "init");
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("returns the branch name on a branch", () => {
    expect(currentCheckout(repo)).toBe("feature");
  });

  // CI checks a PR out detached; `symbolic-ref` exits 1 there and used to
  // crash the baseline measurement instead of falling back to the commit.
  it("returns the commit when HEAD is detached", () => {
    const head = git("rev-parse", "HEAD");
    git("switch", "-q", "--detach");
    expect(currentCheckout(repo)).toBe(head);
  });
});

describe("changedScenarioFiles", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", [...NO_SIGN, ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "reassure-changed-"));
    git("init", "-q", "-b", "main");
    mkdirSync(join(repo, "test-utils"));
    // Long enough for git to see the move as a rename and not as add + delete.
    writeFileSync(
      join(repo, "test-utils/api.ts"),
      "export const x = 1;\n".repeat(20),
    );
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("switch", "-q", "-c", "feature");
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  // `--diff-filter=AM` drops a rename, so a moved test double never reached the
  // base and its scenarios imported a path that did not exist there. The old
  // path goes too: left on the base, it ran next to the copy under the same
  // test names, and Reassure rejected the duplicated names.
  it("copies a renamed scenario file and removes its old path", () => {
    renameSync(
      join(repo, "test-utils/api.ts"),
      join(repo, "test-utils/jellyfinApi.ts"),
    );
    git("add", ".");
    git("commit", "-q", "-m", "move");
    expect(
      changedScenarioFiles("main", git("rev-parse", "HEAD"), repo),
    ).toEqual({
      copy: ["test-utils/jellyfinApi.ts"],
      remove: ["test-utils/api.ts"],
    });
  });

  it("is empty when no scenario file changed", () => {
    writeFileSync(join(repo, "README.md"), "hi\n");
    git("add", ".");
    git("commit", "-q", "-m", "docs");
    expect(
      changedScenarioFiles("main", git("rev-parse", "HEAD"), repo),
    ).toEqual({ copy: [], remove: [] });
  });

  it("includes jest.perf.config.js when changed", () => {
    writeFileSync(join(repo, "jest.perf.config.js"), "module.exports = {};\n");
    git("add", ".");
    git("commit", "-q", "-m", "add perf config");
    expect(
      changedScenarioFiles("main", git("rev-parse", "HEAD"), repo),
    ).toEqual({ copy: ["jest.perf.config.js"], remove: [] });
  });
});

describe("hasDependencyChanges", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", [...NO_SIGN, ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "reassure-deps-"));
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "package.json"), '{"name":"app"}\n');
    writeFileSync(join(repo, "bun.lock"), "{}\n");
    writeFileSync(join(repo, "index.ts"), "export const v = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("switch", "-q", "-c", "feature");
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("returns false when package.json and bun.lock are unchanged", () => {
    writeFileSync(join(repo, "index.ts"), "export const v = 2;\n");
    git("commit", "-qam", "app change");
    expect(hasDependencyChanges("main", git("rev-parse", "HEAD"), repo)).toBe(
      false,
    );
  });

  it("returns true when package.json changed on the branch", () => {
    writeFileSync(join(repo, "package.json"), '{"name":"app","version":"2"}\n');
    git("commit", "-qam", "manifest change");
    expect(hasDependencyChanges("main", git("rev-parse", "HEAD"), repo)).toBe(
      true,
    );
  });

  it("returns true when bun.lock changed on the branch", () => {
    writeFileSync(join(repo, "bun.lock"), '{"lockfileVersion":1}\n');
    git("commit", "-qam", "lock change");
    expect(hasDependencyChanges("main", git("rev-parse", "HEAD"), repo)).toBe(
      true,
    );
  });

  // Two-dot diff (`base..head`) catches lockfile updates that landed on the
  // base after the feature branch diverged, which three-dot (`base...head`)
  // would miss.
  it("returns true when bun.lock changed on the base after branching", () => {
    git("switch", "-q", "main");
    writeFileSync(join(repo, "bun.lock"), '{"lockfileVersion":1}\n');
    git("commit", "-qam", "base lock change");
    git("switch", "-q", "feature");
    expect(hasDependencyChanges("main", git("rev-parse", "HEAD"), repo)).toBe(
      true,
    );
  });
});

describe("hasTrackedChanges", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", [...NO_SIGN, ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "reassure-clean-"));
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.ts"), "export {};\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  // An untracked folder (a leftover submodule checkout, say) blocked the run,
  // and `git stash` cannot clear it.
  it("ignores untracked files", () => {
    mkdirSync(join(repo, "leftover"));
    writeFileSync(join(repo, "leftover/file.txt"), "x\n");
    expect(hasTrackedChanges(repo)).toBe(false);
  });

  it("sees an edited tracked file", () => {
    writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
    expect(hasTrackedChanges(repo)).toBe(true);
  });
});

describe("writeFullScope", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "reassure-full-scope-"));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("widens an existing scope to every scenario", () => {
    mkdirSync(join(directory, ".reassure"));
    writeFileSync(
      join(directory, ".reassure", "scope.txt"),
      "home.perf-test.ts\n",
    );
    writeFullScope(directory);
    expect(
      readFileSync(join(directory, ".reassure", "scope.txt"), "utf8"),
    ).toBe("all\n");
  });

  it("creates the .reassure directory when there is none", () => {
    writeFullScope(directory);
    expect(
      readFileSync(join(directory, ".reassure", "scope.txt"), "utf8"),
    ).toBe("all\n");
  });
});

describe("measuring the base", () => {
  const realBun = execFileSync("which", ["bun"], { encoding: "utf8" }).trim();
  let repo: string;
  let shimDir: string;
  const git = (...args: string[]) =>
    execFileSync("git", [...NO_SIGN, ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  const write = (file: string, content: string) =>
    writeFileSync(join(repo, file), content);
  const fakePerfInstall = () => {
    mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
    write("node_modules/.bin/reassure", "");
    write("node_modules/.bin/jest", "");
  };

  // A stand-in for `reassure --baseline`: like Reassure it writes the result
  // file before running anything, and it fails a scenario that needs code the
  // base does not have. It also records jest.perf.config.js if present so tests
  // can verify config copying onto the base.
  const measure = `const fs = require("fs");
fs.mkdirSync(".reassure", { recursive: true });
fs.writeFileSync(".reassure/baseline.perf", "header\\n");
fs.writeFileSync(".reassure/output.json", "{\\n}");
if (process.argv.includes("perf") && process.env.FAIL_CONTROL) process.exit(1);
if (fs.existsSync("jest.perf.config.js")) {
  fs.appendFileSync(".reassure/baseline.perf", "config:" + fs.readFileSync("jest.perf.config.js", "utf8").trim() + "\\n");
}
let failed = false;
for (const file of fs.readdirSync(".").filter((f) => f.endsWith(".perf-test.ts"))) {
  if (fs.readFileSync(file, "utf8").includes("branch-only")) failed = true;
  else fs.appendFileSync(".reassure/baseline.perf", file + "\\n");
}
process.exit(failed ? 1 : 0);
`;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "reassure-measure-"));
    shimDir = mkdtempSync(join(tmpdir(), "reassure-bun-shim-"));
    writeFileSync(
      join(shimDir, "bun"),
      [
        "#!/bin/sh",
        'echo "$(git rev-parse HEAD) $*" >> "$BUN_LOG"',
        'if [ "$1" = "install" ]; then',
        '  if [ -n "$FAIL_INSTALL_ON" ] && [ "$(git rev-parse HEAD)" = "$FAIL_INSTALL_ON" ]; then',
        "    exit 1",
        "  fi",
        "  mkdir -p node_modules/.bin",
        "  touch node_modules/.bin/reassure node_modules/.bin/jest",
        "  exit 0",
        "fi",
        'exec "$REAL_BUN" "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    git("init", "-q", "-b", "main");
    write(
      "package.json",
      JSON.stringify({
        scripts: {
          "perf:baseline": "node measure.js",
          perf: "node measure.js perf",
        },
      }),
    );
    write("bun.lock", "{}\n");
    write("jest.perf.config.js", "module.exports = { tag: 'base' };\n");
    write(".gitignore", "node_modules\n.reassure\n");
    write("measure.js", measure);
    write("home.perf-test.ts", "// home scenario\n");
    mkdirSync(join(repo, "patches"));
    write("patches/example.patch", "base patch\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("switch", "-q", "-c", "feature");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(shimDir, { recursive: true, force: true });
  });

  const measureBase = (extraEnv: Record<string, string> = {}) => {
    const logFile = join(shimDir, "bun.log");
    rmSync(logFile, { force: true });
    const result = spawnSync(
      realBun,
      [join(__dirname, "reassure-baseline.ts"), "main"],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${shimDir}:${process.env.PATH}`,
          REAL_BUN: realBun,
          BUN_LOG: logFile,
          ...extraEnv,
        },
      },
    );
    const invocations = existsSync(logFile)
      ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean)
      : [];
    const installs = invocations.filter((line) =>
      line.includes(" install --frozen-lockfile"),
    );
    return { status: result.status, installs, invocations };
  };

  // The branch's copy of a scenario file imported code only the branch had,
  // so the whole file failed on the base and lost its baseline: the report
  // then listed its scenarios as added under "No regressions".
  it("keeps the base's own scenarios when the branch's cannot run there", () => {
    write("home.perf-test.ts", "// home scenario, branch-only import\n");
    git("commit", "-qam", "change the scenario");

    const { status } = measureBase();

    expect(status).toBe(0);
    expect(
      readFileSync(join(repo, ".reassure/baseline.perf"), "utf8"),
    ).toContain("home.perf-test.ts");
    // The PR run reads scope.txt, so it widens with the base measurement.
    expect(readFileSync(join(repo, ".reassure/scope.txt"), "utf8")).toBe(
      "all\n",
    );
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("feature");
    expect(git("status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("copies jest.perf.config.js onto the base during baseline measurement", () => {
    write("jest.perf.config.js", "module.exports = { tag: 'branch' };\n");
    git("commit", "-qam", "update perf jest config");

    const { status } = measureBase();

    expect(status).toBe(0);
    expect(
      readFileSync(join(repo, ".reassure/baseline.perf"), "utf8"),
    ).toContain("config:module.exports = { tag: 'branch' };");
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("feature");
    expect(git("status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("copies the base-versus-base comparison as the control", () => {
    const { status, invocations } = measureBase();

    expect(status).toBe(0);
    expect(invocations.some((line) => line.includes(" run perf"))).toBe(true);
    expect(readFileSync(join(repo, ".reassure/control.json"), "utf8")).toBe(
      "{\n}",
    );
  });

  it("fails when the control measurement fails", () => {
    const { status } = measureBase({ FAIL_CONTROL: "1" });

    expect(status).not.toBe(0);
    expect(existsSync(join(repo, ".reassure/control.json"))).toBe(false);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("feature");
  });

  it("passes the scoped scenarios to the baseline and control runs", () => {
    mkdirSync(join(repo, ".reassure"), { recursive: true });
    write(".reassure/scope.txt", "home.perf-test.ts\n");

    const { status, invocations } = measureBase();

    expect(status).toBe(0);
    expect(
      invocations.some((line) =>
        line.includes(
          "run --if-present perf:baseline --runTestsByPath home.perf-test.ts",
        ),
      ),
    ).toBe(true);
    expect(
      invocations.some((line) =>
        line.includes("run perf --runTestsByPath home.perf-test.ts"),
      ),
    ).toBe(true);
  });

  it("skips measurement when the scope is empty", () => {
    mkdirSync(join(repo, ".reassure"), { recursive: true });
    write(".reassure/scope.txt", "");

    const { status, invocations } = measureBase();

    expect(status).toBe(0);
    expect(invocations).toEqual([]);
  });

  it("installs once on the base and skips reinstall on restore when manifests match", () => {
    const baseSha = git("rev-parse", "main");
    write("home.perf-test.ts", "// updated home scenario\n");
    git("commit", "-qam", "update scenario");

    const { status, installs } = measureBase();

    expect(status).toBe(0);
    expect(installs).toEqual([`${baseSha} install --frozen-lockfile`]);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("feature");
  });

  it("installs on the base even when local perf binaries are present", () => {
    const baseSha = git("rev-parse", "main");
    fakePerfInstall();
    write("home.perf-test.ts", "// updated home scenario\n");
    git("commit", "-qam", "update scenario");

    const { status, installs } = measureBase();

    expect(status).toBe(0);
    expect(installs).toEqual([`${baseSha} install --frozen-lockfile`]);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("feature");
  });

  it("reinstalls on base and restore when bun.lock differs", () => {
    fakePerfInstall();
    const baseSha = git("rev-parse", "main");
    write("bun.lock", '{"lockfileVersion":1}\n');
    git("commit", "-qam", "bump lockfile");
    const headSha = git("rev-parse", "HEAD");

    const { status, installs } = measureBase();

    expect(status).toBe(0);
    expect(installs).toEqual([
      `${baseSha} install --frozen-lockfile`,
      `${headSha} install --frozen-lockfile`,
    ]);
  });

  it("reinstalls on base and restore when only a dependency patch differs", () => {
    fakePerfInstall();
    const baseSha = git("rev-parse", "main");
    write("patches/example.patch", "feature patch\n");
    git("commit", "-qam", "update patch");
    const headSha = git("rev-parse", "HEAD");

    const { status, installs } = measureBase();

    expect(status).toBe(0);
    expect(installs).toEqual([
      `${baseSha} install --frozen-lockfile`,
      `${headSha} install --frozen-lockfile`,
    ]);
  });

  it("reinstalls on base and restore when package.json differs", () => {
    fakePerfInstall();
    const baseSha = git("rev-parse", "main");
    write(
      "package.json",
      JSON.stringify({
        scripts: {
          "perf:baseline": "node measure.js",
          perf: "node measure.js perf",
          extra: "echo ok",
        },
      }),
    );
    git("commit", "-qam", "update package.json");
    const headSha = git("rev-parse", "HEAD");

    const { status, installs } = measureBase();

    expect(status).toBe(0);
    expect(installs).toEqual([
      `${baseSha} install --frozen-lockfile`,
      `${headSha} install --frozen-lockfile`,
    ]);
  });

  it("reinstalls on branch restore if the base install fails", () => {
    const baseSha = git("rev-parse", "main");
    const headSha = git("rev-parse", "HEAD");

    const { status, installs } = measureBase({ FAIL_INSTALL_ON: baseSha });

    expect(status).not.toBe(0);
    expect(installs).toEqual([
      `${baseSha} install --frozen-lockfile`,
      `${headSha} install --frozen-lockfile`,
    ]);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("feature");
  });
});
