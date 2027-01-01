import { spawnSync } from "node:child_process";
import {
  type Dirent,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { runInNewContext } from "node:vm";
import ignore from "ignore";
import { familyOf } from "./scripts/ci/prune-compile-caches";

// The CI workflows name modules, paths and commands by hand, and nothing fails
// when one of those lists falls behind the tree: the workflow stays green while
// it checks less than its comments say. These tests pin each list to what it
// stands for, so the drift fails here instead.

const root = __dirname;

const readWorkflow = (name: string) =>
  readFileSync(join(root, ".github/workflows", name), "utf8");

/**
 * The text without YAML and shell comments: a name that is only mentioned
 * does not count.
 */
const withoutComments = (text: string) => text.replace(/(^|\s)#.*$/gm, "$1");

/**
 * The items of the YAML list under `key:`, up to the first line that is not
 * one.
 */
const listUnder = (text: string, key: string) => {
  const lines = withoutComments(text).split("\n");
  const start = lines.findIndex((line) => line.trim() === `${key}:`);
  const items: string[] = [];
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const item = line.match(/^\s*- (["']?)(.+)\1\s*$/);
    if (!item) break;
    items.push(item[2]);
  }
  return items;
};

/**
 * The `runs-on:` value of a top-level job, read inside that job only: from
 * its `  <job>:` line to the next job.
 */
const runnerOf = (workflow: string, job: string) => {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line.trimEnd() === `  ${job}:`);
  if (start < 0) return undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}[\w-]+:\s*$/.test(line)) break;
    const runner = line.match(/^ {4}runs-on:\s*(.+?)\s*$/);
    if (runner) return runner[1];
  }
  return undefined;
};

describe("native-tests.yml", () => {
  // Gradle runs the tasks the command names and no others, so a module left
  // out passes CI whatever a pull request breaks in it. The first version ran
  // mpv-player alone while exoplayer-player and background-downloader had
  // suites of their own, ForegroundPromotionTest among them.
  const tasks = [
    ...withoutComments(readWorkflow("native-tests.yml")).matchAll(
      /:([\w-]+):testDebugUnitTest\b/g,
    ),
  ].map((match) => match[1]);
  const modulesWithJvmTests = readdirSync(join(root, "modules"), {
    withFileTypes: true,
  })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(join(root, "modules", entry.name, "android/src/test")),
    )
    .map((entry) => entry.name);

  test("runs the JVM tests of every module that has some", () => {
    expect(modulesWithJvmTests).not.toEqual([]);
    // A non-empty list here names the modules to add to the Gradle command,
    // as :<module>:testDebugUnitTest.
    expect(modulesWithJvmTests.filter((name) => !tasks.includes(name))).toEqual(
      [],
    );
  });

  // The standalone Swift checks (scripts/ios/test-*.sh) need swiftc, so only
  // a macOS runner can run them: the one every macOS build-ios-* job in
  // build-apps.yml uses, so a runner bump there fails here until the checks
  // follow. The phone signing job runs on Linux because it compiles nothing;
  // the macOS runners that remain are the ones compiling iOS and tvOS. The
  // runner script picks up every check, a new one included.
  test("runs every standalone Swift check on the iOS build runner", () => {
    const workflow = withoutComments(readWorkflow("native-tests.yml"));
    const builds = withoutComments(readWorkflow("build-apps.yml"));
    const iosBuildRunners = [
      ...new Set(
        [...builds.matchAll(/^ {2}(build-ios-[\w-]+):\s*$/gm)]
          .map((match) => runnerOf(builds, match[1]))
          .filter((runner) => runner && !runner.startsWith("ubuntu")),
      ),
    ];
    // One macOS runner for every iOS and tvOS build; more than one means
    // they drifted apart, and none means the checks lost their build image.
    expect(iosBuildRunners).toHaveLength(1);
    expect(iosBuildRunners[0]).toBeDefined();
    expect(runnerOf(workflow, "ios-checks")).toBe(iosBuildRunners[0]);
    expect(workflow).toContain("bash scripts/ios/run-native-checks.sh");
  });

  // Maven Central answers 429 to hosted runners. Gradle and Robolectric each
  // download on their own, so both have to be sent to the mirror, before the
  // tests. The Gradle cache key hashes every .gradle file of the repository:
  // the script has to stay out of it.
  test("reads Maven Central through a mirror", () => {
    const [before, tests] = withoutComments(
      readWorkflow("native-tests.yml"),
    ).split("./gradlew");
    expect(tests).toBeDefined();
    expect(before).toMatch(/> ~\/\.gradle\/init\.d\/[\w-]+\.gradle\b/);
    expect(before).toContain("useMirror(repositories)");
    expect(before).toContain(
      "systemProperty 'robolectric.dependency.repo.url', mirror",
    );
  });

  // The JUnit and Swift readers replay the receiver vectors, and the Swift
  // checks live outside modules/: a change to any of them must start the job.
  test("starts on a change to what the native checks read", () => {
    const rules = listUnder(readWorkflow("native-tests.yml"), "modules");
    expect(rules).toEqual(
      expect.arrayContaining([
        "modules/**",
        "tests/native/**",
        "scripts/ios/**",
        "e2e/fixtures/receiver-protocol/**",
      ]),
    );
  });
});

/**
 * The files of the repository: the tree without .git and without what a
 * .gitignore leaves out, each read from its own directory. Walked in-process
 * rather than asked of `git ls-files`: see bun-test-discovery-leaks-fds.
 */
const repositoryFiles = (
  dir = "",
  rules: { dir: string; ignore: ReturnType<typeof ignore> }[] = [],
): string[] => {
  const gitignore = join(root, dir, ".gitignore");
  const inScope = existsSync(gitignore)
    ? [...rules, { dir, ignore: ignore().add(readFileSync(gitignore, "utf8")) }]
    : rules;
  let entries: Dirent[];
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch (error) {
    // Gone since its parent was listed: another test's temporary directory.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const path = posix.join(dir, entry.name);
    const directory = entry.isDirectory();
    const ignored =
      entry.name === ".git" ||
      inScope.some((rule) =>
        rule.ignore.ignores(
          `${rule.dir ? posix.relative(rule.dir, path) : path}${directory ? "/" : ""}`,
        ),
      );
    if (ignored) return [];
    return directory ? repositoryFiles(path, inScope) : [path];
  });
};

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
// Specs and test doubles never reach the APK the smoke flow drives.
const SPEC_OR_DOUBLE = /\.(test|perf-test)\.[cm]?[jt]sx?$|^test-utils\//;

/**
 * A source file of the walk, read now. A file gone by the time it is read,
 * another test's temporary one, is not part of the repository: undefined.
 */
const sourceOf = (file: string) => {
  if (!SOURCE_FILE.test(file) || SPEC_OR_DOUBLE.test(file)) return undefined;
  try {
    return readFileSync(join(root, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

/** The source files among `files` that carry one of the test ids `ids`. */
const screensDrivenBy = (ids: string[], files: string[]) =>
  files.filter((file) => {
    const source = sourceOf(file);
    return (
      source !== undefined &&
      ids.some((id) => source.includes(`testID='${id}'`))
    );
  });

// Free disk space, dependencies, prebuild and the APK build: about 28 minutes
// when the APK held three architectures, and the throwaway server for the sheet
// flow, about 3 more. It holds one now; the bound stays, for a run without caches.
const MINUTES_BEFORE_THE_EMULATOR = 33;

describe("e2e-tier1-android.yml", () => {
  const workflow = readWorkflow("e2e-tier1-android.yml");

  test("drives screens by test ids the app has", () => {
    // The flows are the ones the emulator steps run, whatever suite they
    // belong to. They run at night and on request, so an id a screen lost
    // would otherwise only show the next day.
    const flows = [
      ...new Set(
        [...withoutComments(workflow).matchAll(/--flow (\S+\.yml)/g)].map(
          (match) => match[1],
        ),
      ),
    ];
    expect(flows).not.toEqual([]);
    const ids = flows
      .flatMap((flow) => [
        ...readFileSync(join(root, flow), "utf8").matchAll(/id: "([^"]+)"/g),
      ])
      .map((match) => match[1]);
    expect(ids).not.toEqual([]);
    const files = repositoryFiles();
    // A non-empty list here names ids no screen has: a typo, or a test id the
    // flow needs and the screen lost.
    expect(
      ids.filter((id) => screensDrivenBy([id], files).length === 0),
    ).toEqual([]);
  });

  // The TV font size rule's test writes a probe under components/tv/ and
  // removes it, and Jest runs the two files at once: the walk listed the
  // probe, then reading it failed with ENOENT (seen 2026-11-03).
  test("passes over a file removed between the walk and its read", () => {
    expect(
      screensDrivenBy(
        ["server-url"],
        ["components/tv/.lint-probe-gone/Probe.tsx"],
      ),
    ).toEqual([]);
  });

  // The same probe's directory can go between the listing of components/tv/
  // and its own.
  test("passes over a directory removed between the walk and its read", () => {
    expect(repositoryFiles("components/tv/.lint-probe-gone")).toEqual([]);
  });

  test("builds the APK for the emulator's architecture only", () => {
    // app.json lists three, and each one compiles all the native code again.
    const build = withoutComments(workflow)
      .split(/\n(?=[ \t]*- name: )/)
      .filter((step) => step.includes("run: bun run build:android:local"));
    expect(build).toHaveLength(1);
    const built = build[0].match(
      /^ +ORG_GRADLE_PROJECT_reactNativeArchitectures: (\S+)$/m,
    )?.[1];
    const emulated = [
      ...withoutComments(workflow).matchAll(/^ +arch: (\S+)$/gm),
    ].map((match) => match[1]);
    expect(emulated).not.toEqual([]);
    expect([...new Set(emulated)]).toEqual([built]);
  });

  describe("the emulator steps", () => {
    // A hung attempt that runs the job into its timeout cancels the job, and a
    // cancelled job skips the retry and the upload of the evidence.
    const job = workflow.slice(workflow.indexOf("\n  maestro:"));
    const minutes = (text: string) =>
      Number(text.match(/^\s*timeout-minutes:\s*(\d+)/m)?.[1]);
    const emulatorSteps = job
      .split(/\n(?=[ \t]*- name: )/)
      .filter((step) => step.includes("reactivecircus/android-emulator-runner"))
      .map((step) => ({
        name: step.match(/- name: (.+)/)?.[1],
        step: withoutComments(step),
      }));

    test.each(emulatorSteps)(
      "$name ends a hung attempt as a failure",
      ({ step }) => {
        // Maestro alone waits on a stalled device for as long as the job lets
        // it; maestro.py stops it and fails the attempt, and the runner then
        // shuts the emulator down before the retry boots one.
        expect(step).not.toMatch(/\bmaestro\s+test\b/);
        const flowSeconds = [
          ...step.matchAll(/e2e\/bench\/maestro\.py .*--timeout[ =](\d+)/g),
        ].reduce((sum, match) => sum + Number(match[1]), 0);
        expect(flowSeconds).toBeGreaterThan(0);
        // The step's own bound, which covers the boot and the install too,
        // comes after all of its flows.
        expect(flowSeconds).toBeLessThan(minutes(step) * 60);
      },
    );

    test("both attempts fit in the job after the build", () => {
      const attempts = emulatorSteps.reduce(
        (sum, { step }) => sum + minutes(step),
        0,
      );
      expect(attempts).toBeLessThanOrEqual(
        minutes(job) - MINUTES_BEFORE_THE_EMULATOR,
      );
    });
  });
});

describe.each([
  "native-tests.yml",
  "e2e-tier1-android.yml",
  "perf.yml",
  "perf-comment.yml",
])("%s checkouts", (name) => {
  // Every job installs and builds the pull request's own code after its
  // checkout, which would otherwise leave a usable token in .git/config, as
  // build-apps.yml already avoids.
  const checkouts = withoutComments(readWorkflow(name))
    .split(/\n(?=[ \t]*- (?:name|uses): )/)
    .filter((step) => /uses: actions\/checkout@/.test(step));

  test("none keeps the token after the checkout", () => {
    expect(checkouts).not.toEqual([]);
    expect(
      checkouts.filter((step) => !/persist-credentials: false\b/.test(step)),
    ).toEqual([]);
  });
});

/** The script of the step named `name`, as bash (`run`) or github-script (`script`) is given it. */
const runOf = (text: string, name: string, key: "run" | "script" = "run") => {
  const lines = text.split("\n");
  const step = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  const run = lines.findIndex(
    (line, i) => i > step && line.trim() === `${key}: |`,
  );
  const indent = lines[run].search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.search(/\S/) <= indent) break;
    body.push(line.slice(indent + 2));
  }
  return body.join("\n");
};

test("validates the signed iOS repack before the signed branch exits", () => {
  const action = readFileSync(
    join(root, ".github/actions/repack/action.yml"),
    "utf8",
  );
  const script = runOf(
    withoutComments(action),
    "📦 Repack with this commit's JS",
  );
  const signed = script.match(
    /if \[ "\$SIGNED" = "true" \]; then([\s\S]*?)\n\s*fi\b/,
  )?.[1];
  expect(signed?.trim().split(/\n\s*/)).toEqual([
    expect.stringMatching(/^bun scripts\/ci\/repack-signed-ios\.ts /),
    'bun scripts/ci/assert-signed-ios.ts "$OUTPUT" "$RUNNER_TEMP/signing"',
    "exit 0",
  ]);
});

// The two jobs that comment run on workflow_run, with a token that can write,
// on an artifact the PR's own run made and could fill with anything, links
// included. unzip writes every entry it is given, so each job lists the zip
// first, stops on anything but the files it reads, and unpacks only those.
type UnpackShape = {
  entries: string[];
  files: string[];
};

const permutations = (items: string[]): string[][] =>
  items.length === 1
    ? [items]
    : items.flatMap((item, index) =>
        permutations(items.filter((_, i) => i !== index)).map((rest) => [
          item,
          ...rest,
        ]),
      );

const unpackCases: {
  name: string;
  step: string;
  shapes: UnpackShape[];
  invalid: [string, string[]][];
}[] = [
  {
    name: "plugin-parity-comment.yml",
    step: "📂 Unpack the report",
    shapes: [
      {
        entries: ["pr-number", "report.json"],
        files: ["pr-number", "report.json"],
      },
    ],
    invalid: [
      ["an extra entry", ["pr-number", "report.json", "node_modules/.bin/bun"]],
      ["one of them missing", ["pr-number"]],
      ["one of them twice", ["pr-number", "report.json", "pr-number"]],
    ],
  },
  {
    name: "perf-comment.yml",
    step: "📂 Unpack results",
    shapes: [
      {
        entries: ["control.json", "output.json", "pr-number"],
        files: ["control.json", "output.json", "pr-number"],
      },
    ],
    invalid: [
      [
        "an extra entry",
        ["control.json", "output.json", "pr-number", "node_modules/.bin/bun"],
      ],
      ["the legacy shape", ["output.json", "pr-number"]],
      ["only pr-number", ["pr-number"]],
      ["pr-number missing", ["control.json", "output.json"]],
      [
        "one file twice",
        ["control.json", "output.json", "pr-number", "control.json"],
      ],
    ],
  },
];

describe.each(unpackCases)("$name", ({ name, step, shapes, invalid }) => {
  const script = runOf(readWorkflow(name), step);

  // The step as GitHub runs it, with unzip standing in: -Z1 lists the entries
  // given, and anything else it is asked is written to a log.
  const unpack = (entries: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "unpack-"));
    try {
      mkdirSync(join(dir, "bin"));
      writeFileSync(
        join(dir, "bin/unzip"),
        '#!/bin/sh\nif [ "$1" = -Z1 ]; then printf "%s\\n" $ENTRIES; else echo "$*" >> "$LOG"; fi\n',
        { mode: 0o755 },
      );
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(dir, "bin")}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: join(dir, "github-output"),
          ENTRIES: entries.join(" "),
          LOG: join(dir, "log"),
        },
      });
      const log = join(dir, "log");
      const output = join(dir, "github-output");
      return {
        code: result.status,
        asked: existsSync(log) ? readFileSync(log, "utf8").trim() : "",
        output: existsSync(output) ? readFileSync(output, "utf8") : "",
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test.each(shapes)(
    "unpacks an accepted artifact shape, flat",
    ({ entries, files }) => {
      const orders = entries.length === 1 ? [entries] : permutations(entries);
      for (const order of orders) {
        const { code, asked, output } = unpack(order);

        expect(code).toBe(0);
        expect(asked.split(/\s+/)).toEqual([
          "-o",
          "-j",
          expect.stringMatching(/\.zip$/),
          ...files,
          "-d",
          expect.any(String),
        ]);
        expect(output).toBe("");
      }
    },
  );

  test.each(invalid)(
    "stops on an artifact with %s, before unpacking anything",
    (_, entries) => {
      const { code, asked } = unpack(entries);

      expect(code).not.toBe(0);
      expect(asked).toBe("");
    },
  );
});

// Neither gates a merge and both are slow, so they run on a pull request only
// while it has their label, and another label neither starts nor cancels one.
describe.each([
  ["perf.yml", "perf"],
  ["e2e-tier1-android.yml", "e2e"],
])("%s on a pull request", (file, label) => {
  const workflow = withoutComments(readWorkflow(file));

  test(`runs only with the ${label} label`, () => {
    expect(workflow).toContain(
      "types: [opened, synchronize, reopened, labeled]",
    );
    expect(workflow).toContain(
      `if: github.event_name != 'pull_request' || (contains(github.event.pull_request.labels.*.name, '${label}') && (github.event.action != 'labeled' || github.event.label.name == '${label}'))`,
    );
  });

  test("is not cancelled by another label", () => {
    expect(workflow).toContain(
      `github.event.action == 'labeled' && github.event.label.name != '${label}' && format('-{0}', github.run_id)`,
    );
  });
});

describe("perf.yml", () => {
  const workflow = withoutComments(readWorkflow("perf.yml"));

  test("supports manual check_stability dispatch running perf:stability", () => {
    expect(workflow).toMatch(
      /workflow_dispatch:\s*\n\s+inputs:\s*\n\s+check_stability:[\s\S]*?type:\s*boolean[\s\S]*?default:\s*false/,
    );
    expect(workflow).toContain("bun run perf:stability");
  });

  test("uploads raw output.json, control.json and pr-number instead of pre-rendered markdown", () => {
    expect(workflow).toContain(".reassure/output.json");
    expect(workflow).toContain(".reassure/control.json");
    expect(workflow).toContain(".reassure/pr-number");
    expect(workflow).not.toContain(".reassure/comment.md");
    expect(workflow).not.toContain("scripts/reassure-report.ts");
  });
});

describe("perf-comment.yml contract", () => {
  const workflow = withoutComments(readWorkflow("perf-comment.yml"));

  test("serializes runs per PR branch with a max concurrency queue", () => {
    expect(workflow).toMatch(
      /concurrency:\s*\n\s+group:\s*perf-comment-\$\{\{\s*github\.event\.workflow_run\.head_repository\.full_name\s*\}\}-\$\{\{\s*github\.event\.workflow_run\.head_branch\s*\}\}\s*\n\s+cancel-in-progress:\s*false\s*\n\s+queue:\s*max/,
    );
  });

  test("runs on success and failure, reading artifacts only after a success", () => {
    expect(workflow).toContain(
      "github.event.workflow_run.event == 'pull_request' && (github.event.workflow_run.conclusion == 'success' || github.event.workflow_run.conclusion == 'failure')",
    );
    for (const name of ["📥 Download results", "📂 Unpack results"]) {
      expect(workflow).toMatch(
        new RegExp(
          `- name: ${name}\\n(?:\\s+(?:id|if):[^\\n]+\\n)*\\s+if: github\\.event\\.workflow_run\\.conclusion == 'success'`,
        ),
      );
    }
    expect(workflow).toMatch(/- name: 🔎 Check results\n\s+id: check\n/);
  });

  test("sparse-checkouts only scripts/reassure-report.ts from the default branch into trusted", () => {
    expect(workflow).toMatch(
      /ref:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/,
    );
    expect(workflow).toContain("path: trusted");
    expect(workflow).toContain("sparse-checkout: scripts/reassure-report.ts");
    expect(workflow).toContain("sparse-checkout-cone-mode: false");
    expect(workflow).toContain("persist-credentials: false");
  });

  test("renders success and failure comments with the head SHA and workflow run URL", () => {
    expect(workflow).toContain(
      `HEAD_SHA: \${{ github.event.workflow_run.head_sha }}`,
    );
    expect(workflow).toContain(
      `CONCLUSION: \${{ github.event.workflow_run.conclusion }}`,
    );
    expect(workflow).toContain(
      'bun trusted/scripts/reassure-report.ts "$RUNNER_TEMP/reassure/output.json" rendered/comment.md --head-sha "$HEAD_SHA" --run-url "$RUN_URL"',
    );
    expect(workflow).toContain(
      'bun trusted/scripts/reassure-report.ts --failed rendered/comment.md --head-sha "$HEAD_SHA" --run-url "$RUN_URL"',
    );
  });

  describe("resolving the PR of a failed run", () => {
    const script = runOf(
      readWorkflow("perf-comment.yml"),
      "🔎 Check results",
      "script",
    );
    const headSha = "0123456789abcdef0123456789abcdef01234567";

    const resolve = async ({
      pullRequests = [],
      listed = [],
      measuredSha = headSha,
    }: {
      pullRequests?: { number: number }[];
      listed?: { number: number }[];
      measuredSha?: string;
    }) => {
      const list = jest.fn().mockResolvedValue({ data: listed });
      const get = jest.fn().mockResolvedValue({
        data: { head: { sha: measuredSha } },
      });
      const setOutput = jest.fn();
      const notice = jest.fn();
      await runInNewContext(`(async () => {\n${script}\n})()`, {
        github: { rest: { pulls: { list, get } } },
        process: { env: {} },
        context: {
          repo: { owner: "streamyfin", repo: "streamyfin" },
          payload: {
            workflow_run: {
              conclusion: "failure",
              pull_requests: pullRequests,
              head_repository: { owner: { login: "fork-owner" } },
              head_branch: "feature",
              head_sha: headSha,
            },
          },
        },
        core: { setOutput, notice },
      });
      return { list, get, setOutput, notice };
    };

    it("uses the pull request number the workflow run carries", async () => {
      const { list, get, setOutput } = await resolve({
        pullRequests: [{ number: 42 }],
      });
      expect(list).not.toHaveBeenCalled();
      expect(get).toHaveBeenCalledWith({
        owner: "streamyfin",
        repo: "streamyfin",
        pull_number: 42,
      });
      expect(setOutput).toHaveBeenCalledWith("number", 42);
    });

    it("finds a fork pull request by its head owner and branch", async () => {
      const { list, setOutput } = await resolve({ listed: [{ number: 43 }] });
      expect(list).toHaveBeenCalledWith({
        owner: "streamyfin",
        repo: "streamyfin",
        state: "open",
        head: "fork-owner:feature",
      });
      expect(setOutput).toHaveBeenCalledWith("number", 43);
    });

    it("does not comment when the pull request head has moved on", async () => {
      const { setOutput, notice } = await resolve({
        pullRequests: [{ number: 42 }],
        measuredSha: "abcdef0123456789abcdef0123456789abcdef01",
      });
      expect(setOutput).not.toHaveBeenCalled();
      expect(notice).toHaveBeenCalledWith(
        "PR #42 is no longer at the commit this run measured.",
      );
    });
  });

  test("exits cleanly with a notice when the PR head commit has moved on", () => {
    expect(workflow).toMatch(
      /if\s*\(pr\.head\.sha\s*!==\s*context\.payload\.workflow_run\.head_sha\)\s*\{\s*\n\s*core\.notice\(/,
    );
  });

  describe("adopting a legacy report", () => {
    const legacy = {
      id: 1,
      user: { login: "github-actions[bot]" },
      body: "<!-- reassure-performance -->\nOld report",
    };
    const current = {
      ...legacy,
      id: 2,
      body: "New report\n<!-- Sticky Pull Request Commentreassure-performance -->",
    };
    const human = { ...legacy, id: 3, user: { login: "contributor" } };
    const adopt = async (comments: (typeof legacy)[]) => {
      const listComments = jest.fn();
      const paginate = jest.fn().mockResolvedValue(comments);
      const updateComment = jest.fn();
      const script = runOf(
        readWorkflow("perf-comment.yml"),
        "🏷️ Adopt legacy performance comment",
        "script",
      );
      await runInNewContext(`(async () => {\n${script}\n})()`, {
        github: { paginate, rest: { issues: { listComments, updateComment } } },
        context: { repo: { owner: "streamyfin", repo: "streamyfin" } },
        process: { env: { PR_NUMBER: "42" } },
      });
      expect(paginate).toHaveBeenCalledWith(listComments, {
        owner: "streamyfin",
        repo: "streamyfin",
        issue_number: 42,
      });
      return updateComment;
    };

    it("renames the marker on a legacy comment the bot owns", async () => {
      const update = await adopt([human, legacy]);
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith({
        owner: "streamyfin",
        repo: "streamyfin",
        comment_id: legacy.id,
        body: "<!-- Sticky Pull Request Commentreassure-performance -->\nOld report",
      });
    });

    it("leaves a PR with no legacy comment alone", async () => {
      expect(await adopt([human])).not.toHaveBeenCalled();
    });

    it("does not adopt once a sticky comment exists", async () => {
      expect(await adopt([legacy, current])).not.toHaveBeenCalled();
    });
  });

  test("updates a single sticky PR comment in place with header reassure-performance", () => {
    const source = readWorkflow("perf-comment.yml");
    expect(source).toMatch(
      /- name: 🏷️ Adopt legacy performance comment\n\s+if: steps\.check\.outputs\.number/,
    );
    expect(source.indexOf("- name: ✍️ Render the comment")).toBeLessThan(
      source.indexOf("- name: 🏷️ Adopt legacy performance comment"),
    );
    expect(
      source.indexOf("- name: 🏷️ Adopt legacy performance comment"),
    ).toBeLessThan(source.indexOf("- name: 💬 Comment on the PR"));
    expect(workflow).toContain(
      "uses: marocchino/sticky-pull-request-comment@c3e6139e1aa911ef0265c0fbefdcf036f68acdfe",
    );
    expect(workflow).toMatch(
      /number:\s*\$\{\{\s*steps\.check\.outputs\.number\s*\}\}/,
    );
    expect(workflow).toContain("header: reassure-performance");
    expect(workflow).toContain("path: rendered/comment.md");
  });
});

describe("linting.yml", () => {
  // CONTRIBUTING.md asks for `bun run test` before a pull request, and CI runs
  // the same commands: one job each for those develop requires by name, one job
  // for the rest. Both lists are kept by hand: CI gained the bench's own tests
  // and the local gate did not.
  const linting = withoutComments(readWorkflow("linting.yml"));
  const matrixCommands = listUnder(linting, "command");
  const sharedJobCommands = [
    ...linting.matchAll(/^ +run: bun run ([\w:-]+)$/gm),
  ].map((match) => match[1]);
  const ciCommands = [...matrixCommands, ...sharedJobCommands];
  const localGate: string[] = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  )
    .scripts.test.split("&&")
    .map((command: string) => command.trim().replace(/^bun run /, ""));
  // Biome without its fixes; the local gate runs the same rules through `lint`.
  const CI_ONLY = ["check"];

  test("bun run test runs every command of the CI gate", () => {
    expect(ciCommands).toContain("test:unit");
    // A non-empty list here names the scripts to chain into `test` in
    // package.json.
    expect(
      ciCommands.filter(
        (command) => !CI_ONLY.includes(command) && !localGate.includes(command),
      ),
    ).toEqual([]);
    expect(
      localGate.filter((command) => !ciCommands.includes(command)),
    ).toEqual([]);
  });

  // develop requires "🔍 Lint & Test (<command>)" by name: a command that leaves
  // the matrix would block every pull request on a check that never comes.
  test("keeps a job for each command develop requires", () => {
    expect(linting).toMatch(
      /name: "🔍 Lint & Test \(\$\{\{ matrix\.command \}\}\)"/,
    );
    expect([...matrixCommands].sort()).toEqual([
      "check",
      "format",
      "lint",
      "typecheck",
    ]);
  });
});

// The merge queue ran these on the very commit it pushes to develop.
test.each(["linting.yml", "check-lockfile.yml"])(
  "%s does not run again on develop",
  (name) => {
    const workflow = withoutComments(readWorkflow(name));
    expect(workflow).toMatch(/^ {2}merge_group:/m);
    expect(workflow).not.toMatch(/^ {2}push:/m);
  },
);

const workflowFiles = readdirSync(join(root, ".github/workflows")).filter(
  (name) => /\.ya?ml$/.test(name),
);

describe("every workflow", () => {
  // GitHub blocks pull_request_target by default on public repositories since
  // 2026-12-02. A blocked run ends in startup_failure before any job starts,
  // so the workflow looks wired and does nothing: the merge conflict labeler
  // lost its pull request trigger that way.
  test("starts on no event GitHub blocks by default", () => {
    expect(
      workflowFiles.filter((name) =>
        /\bpull_request_target\b/.test(withoutComments(readWorkflow(name))),
      ),
    ).toEqual([]);
  });

  // GitHub starts no workflow for what GITHUB_TOKEN does. A pull request that
  // token puts in the merge queue gets no run for its group, and the queue
  // stalls on checks that never come, as it did for #2257 and #2955.
  test("leaves the merge queue to a person", () => {
    const merges =
      /\bgh pr merge\b|enablePullRequestAutoMerge|enqueuePullRequest|enable-pull-request-automerge/;
    expect(
      workflowFiles.filter((name) =>
        merges.test(withoutComments(readWorkflow(name))),
      ),
    ).toEqual([]);
  });
});

/** The `on:` block of a workflow, without its comments. */
const triggersOf = (name: string) =>
  withoutComments(readWorkflow(name)).match(/^on:\n(?:(?: .*)?\n)+/m)?.[0] ??
  "";

describe("release.yml", () => {
  const eas = JSON.parse(readFileSync(join(root, "eas.json"), "utf8"));
  /** The build targets of the matrix, each with its keys. */
  const targets = withoutComments(readWorkflow("release.yml"))
    .split(/^ {8}include:\n/m)[1]
    .split(/^ {4}steps:/m)[0]
    .split(/^ {10}- (?=name: )/m)
    .slice(1)
    .map((entry) =>
      Object.fromEntries(
        [...entry.matchAll(/^(?: {12})?(\w+): (.+)$/gm)].map(
          ([, key, value]) => [key, value.trim()],
        ),
      ),
    );

  test("builds every target with a profile and a build config that exist", () => {
    expect(targets.length).toBeGreaterThan(0);
    for (const { name, platform, profile } of targets) {
      expect({ name, platform, profile }).toEqual({
        name: expect.any(String),
        platform: expect.any(String),
        profile: expect.any(String),
      });
      const config = eas.build[profile]?.[platform]?.config;
      expect([profile, platform, config]).toEqual([
        profile,
        platform,
        expect.any(String),
      ]);
      expect(existsSync(join(root, ".eas/build", config))).toBe(true);
    }
  });

  test("submits every store build with a submit profile of its own", () => {
    const submitted = targets.filter(({ submit }) => submit === "true");
    expect(submitted.length).toBeGreaterThan(0);
    for (const { platform, profile } of submitted) {
      expect(eas.submit[profile]?.[platform]).toBeDefined();
    }
  });

  test("gates every target with an environment of its own", () => {
    const environments = targets.map(({ environment }) => environment);
    expect(environments).not.toContain(undefined);
    expect(new Set(environments).size).toBe(environments.length);
  });

  // Play's phone tracks refuse a build that requires leanback, its Android TV
  // tracks one that does not.
  test("sends the Android TV build to a TV track and the phone build to none", () => {
    expect(eas.submit.production_tv.android.track).toMatch(/^tv:/);
    expect(eas.submit.production.android.track).not.toMatch(/^tv:/);
  });
});

describe("the caches", () => {
  // A run reads the caches of its own branch and of the default one, so what a
  // pull request or a merge queue entry saves serves no other. Those copies
  // filled the 10 GB of the repository and pushed develop's caches out.
  // setup-bun keeps the bun binary in the same place.
  const USES_A_CACHE =
    /uses: (actions\/cache(\/save)?@|oven-sh\/setup-bun@|\.\/\.github\/actions\/setup-ccache)/;
  const eventsOf = (name: string) =>
    [...triggersOf(name).matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]);
  // A run started by hand does not make a workflow one that feeds develop.
  const neverRunsOnDevelop = workflowFiles.filter((name) => {
    const events = eventsOf(name).filter(
      (event) => event !== "workflow_dispatch",
    );
    return (
      events.length > 0 &&
      events.every((event) => ["pull_request", "merge_group"].includes(event))
    );
  });
  const cached = neverRunsOnDevelop.filter((name) =>
    USES_A_CACHE.test(withoutComments(readWorkflow(name))),
  );

  test("are only read by a workflow of pull requests and the queue", () => {
    expect(cached).not.toEqual([]);
    // At the top level it holds for every job; one that sets its own mode
    // would override it.
    expect(
      cached.filter((name) => {
        const modes = [
          ...withoutComments(readWorkflow(name)).matchAll(
            /^( *)cache-mode: *(\S+)/gm,
          ),
        ].map((match) => `${match[1]}${match[2]}`);
        return modes.length !== 1 || modes[0] !== "read";
      }),
    ).toEqual([]);
  });
});

const nameOf = (file: string) =>
  readWorkflow(file).match(/^name:\s*(.+?)\s*$/m)?.[1] ?? file;

/** The `action.yml` of each local action, without its comments. */
const localActions = new Map(
  readdirSync(join(root, ".github/actions")).map((name) => [
    name,
    withoutComments(
      readFileSync(join(root, ".github/actions", name, "action.yml"), "utf8"),
    ),
  ]),
);

// It runs on develop and on every pull request, and no other branch can restore
// what a pull request saves: those copies pushed develop's out of the 10 GB.
test("build-apps.yml saves its caches on develop only", () => {
  const workflow = withoutComments(readWorkflow("build-apps.yml"));
  expect(workflow).toContain("uses: ./.github/actions/cache-on-develop");
  expect(workflow).not.toMatch(/uses: actions\/cache(\/save)?@/);

  const cacheSteps = (name: string) =>
    [
      ...(localActions.get(name) ?? "").matchAll(
        /- if: (.+)\n\s+uses: (actions\/cache\S*)@(\S+).*\n\s+with:\n((?: {8}.*\n|\s*\n)+)/g,
      ),
    ].map(([, condition, action, pin, inputs]) => ({
      condition,
      action,
      pin,
      inputs: inputs.replace(/\s+/g, " ").trim(),
    }));
  const [{ pin }] = cacheSteps("cache-on-develop");
  for (const name of [
    "cache-on-develop",
    "setup-ccache",
    "setup-android-cache",
  ]) {
    const steps = cacheSteps(name);
    // Both steps name the same cache, or a pull request restores another one
    // than develop saves.
    const inputs = steps[0]?.inputs;
    expect({ name, steps }).toEqual({
      name,
      steps: [
        {
          condition: "github.ref == 'refs/heads/develop'",
          action: "actions/cache",
          pin,
          inputs,
        },
        {
          condition: "github.ref != 'refs/heads/develop'",
          action: "actions/cache/restore",
          pin,
          inputs,
        },
      ],
    });
    // No other step of the action touches a cache.
    expect(localActions.get(name)?.match(/uses: actions\/cache/g)).toHaveLength(
      steps.length,
    );
  }
});

// Two composite actions deep, the post step of actions/cache gets empty inputs:
// it saves nothing and the job stays green. develop kept no compile cache that
// way (run 52715831921).
test("no composite action calls cache-on-develop", () => {
  expect(localActions.has("cache-on-develop")).toBe(true);
  expect(
    [...localActions]
      .filter(([, text]) => /uses: .*\/cache-on-develop\b/.test(text))
      .map(([name]) => name),
  ).toEqual([]);
});

// Gradle never drops an entry of a build cache that came from another runner:
// it dates them by a journal kept elsewhere, so all of them look read today. The
// saved folder grew by 12 to 14 % with each build. It has to start empty.
describe("the Gradle build cache saved by setup-android-cache", () => {
  const SAVED = ".gradle/caches/build-cache-1";
  const RESTORED = ".gradle/restored-build-cache";
  const action = readFileSync(
    join(root, ".github/actions/setup-android-cache/action.yml"),
    "utf8",
  );
  const script = action.match(
    /- name: Read the restored .+\n +shell: bash\n +run: \|\n((?: {8}.*\n|\n)+)/,
  )?.[1];

  /** The step as GitHub runs it, in a home that holds the files given. */
  const afterStep = (files: Record<string, string>) => {
    const home = mkdtempSync(join(tmpdir(), "gradle-home-"));
    try {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(home, path, ".."), { recursive: true });
        writeFileSync(join(home, path), text);
      }
      const { status } = spawnSync(
        "bash",
        ["-eo", "pipefail", "-c", (script ?? "exit 99").replace(/^ {8}/gm, "")],
        { env: { ...process.env, HOME: home } },
      );
      const read = (path: string) =>
        existsSync(join(home, path))
          ? readFileSync(join(home, path), "utf8")
          : undefined;
      return {
        status,
        saved: read(`${SAVED}/entry`),
        restored: read(`${RESTORED}/entry`),
        init: read(".gradle/init.d/restored-build-cache.gradle"),
      };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  test("starts empty, and Gradle reads the restored entries elsewhere", () => {
    expect(action).toContain(`          ~/${SAVED}\n`);
    const { status, saved, restored, init } = afterStep({
      [`${SAVED}/entry`]: "compiled",
    });
    expect({ status, saved, restored }).toEqual({
      status: 0,
      saved: undefined,
      restored: "compiled",
    });
    // Read-only: an entry that nothing reads must not come back.
    expect(init).toMatch(/remote\(DirectoryBuildCache\)/);
    expect(init).toContain("push = false");
    expect(`.gradle/${init?.match(/gradleUserHomeDir, '(.+)'/)?.[1]}`).toBe(
      RESTORED,
    );
  });

  test("is set up the same way when no cache was restored", () => {
    const { status, init } = afterStep({});
    expect(status).toBe(0);
    expect(init).toBe(afterStep({ [`${SAVED}/entry`]: "x" }).init);
  });

  // actions/cache would restore into the folder after it was moved away.
  test("is set aside after the restore", () => {
    const steps = withoutComments(action);
    expect(steps.indexOf("name: Read the restored")).toBeGreaterThan(
      steps.lastIndexOf("uses: actions/cache"),
    );
  });
});

// A pull request runs the workflow of its merge with develop on the files of its
// own head. One behind develop lacks an action added since, and the job failed
// with "Can't find 'action.yml'" (run 49471212755).
test("jobs on a pull request's head take the shared actions from the workflow's commit", () => {
  const TAKES_THEM =
    /if: github\.event_name == 'pull_request'\n +run: \|\n +git fetch .* origin "\$GITHUB_SHA"\n +git restore --source=FETCH_HEAD --worktree -- \.github\/actions\n/;
  const jobs = workflowFiles.flatMap((name) =>
    withoutComments(readWorkflow(name))
      .split(/^ {2}(?=[\w-]+:\s*$)/m)
      .filter(
        (job) =>
          job.includes("ref: ${{ github.event.pull_request.head.sha") &&
          job.includes("uses: ./.github/actions/"),
      )
      .map((job) => ({ job, name: `${name} ${job.split(":")[0]}` })),
  );
  expect(jobs).not.toEqual([]);
  expect(
    jobs
      .filter(({ job }) => {
        const taken = job.search(TAKES_THEM);
        return taken < 0 || taken > job.indexOf("uses: ./.github/actions/");
      })
      .map(({ name }) => name),
  ).toEqual([]);
});

// A local action fetches the actions it uses when it runs. Two in one parallel
// group fetched actions/cache at once and broke each other's copy.
test("no parallel group runs a local action", () => {
  const groups = workflowFiles.flatMap((file) =>
    [
      ...withoutComments(readWorkflow(file)).matchAll(
        /^( *)- parallel:\n((?:\1 {4}.*\n|\n)+)/gm,
      ),
    ].map(([, , steps]) => ({ file, steps })),
  );
  expect(groups).not.toEqual([]);
  expect(
    groups
      .filter(({ steps }) => /uses: ["']?\.\//.test(steps))
      .map(({ file }) => file),
  ).toEqual([]);
});

// GitHub gives up on a job when no Mac takes it within 15 to 28 minutes. The
// signing job, which the merge queue requires, then had no IPA and failed, and
// the queue dropped a green pull request (runs 52512931891 and 52545054528).
describe("the merge queue's second try for a Mac", () => {
  const FIRST = "build-ios-phone-unsigned";
  const SECOND = "build-ios-phone-unsigned-retry";
  const jobs = withoutComments(readWorkflow("build-apps.yml")).split(
    /^ {2}(?=[\w-]+:\s*$)/m,
  );
  const jobOf = (id: string) =>
    jobs.find((job) => job.startsWith(`${id}:\n`)) ?? "";

  type Need = { result: string; outputs?: Record<string, string> };

  /** What GitHub makes of the expression under `key`. */
  const evaluate = (
    id: string,
    key: string,
    needs: Record<string, Need>,
    { event = "merge_group", cancelled = false } = {},
  ) => {
    const expression =
      jobOf(id).match(
        new RegExp(`^ {4,6}${key}: \\$\\{\\{ (.+) \\}\\}$`, "m"),
      )?.[1] ?? "undefined";
    return runInNewContext(
      expression.replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]'),
      {
        needs,
        github: { event_name: event, event: { head_commit: {} } },
        always: () => true,
        cancelled: () => cancelled,
        contains: (list: string | string[] | undefined, item: string) =>
          (list ?? "").includes(item),
        fromJSON: JSON.parse,
      },
    );
  };

  const RUNNER = "GitHub Actions 1";

  test.each([
    // What GitHub hands the next jobs, though its API says "cancelled".
    ["starts after no Mac took the first one", "abandoned", "", true],
    ["starts when GitHub calls that cancelled", "cancelled", "", true],
    ["starts when GitHub calls that a failure", "failure", "", true],
    ["is not for a build that failed", "failure", RUNNER, false],
    ["is not for a build that ran out of time", "cancelled", RUNNER, false],
    ["is not for a build that passed", "success", RUNNER, false],
    ["is not for a repack that spared the build", "skipped", "", false],
  ])("%s", (_, result, runner, starts) => {
    const needs = {
      "repack-ios-phone": { result: "skipped" },
      [FIRST]: { result, outputs: { runner } },
    };
    expect(evaluate(SECOND, "if", needs)).toBe(starts);
    // The signed IPA is there: the signing job is skipped, and needs no input.
    expect(
      evaluate(SECOND, "if", {
        ...needs,
        "repack-ios-phone": { result: "success" },
      }),
    ).toBe(false);
    // A push cancels the whole run: it must not start again.
    expect(evaluate(SECOND, "if", needs, { cancelled: true })).toBe(false);
    // A re-run of the finished run does it there, and drops nothing.
    expect(evaluate(SECOND, "if", needs, { event: "pull_request" })).toBe(
      false,
    );
  });

  test("knows whether a runner took the first one", () => {
    expect(jobOf(FIRST)).toMatch(/^ {6}runner: \$\{\{ runner\.name \}\}$/m);
  });

  test("waits for the first one, and the signing job for both", () => {
    const needsOf = (id: string) =>
      jobOf(id)
        .match(/^ {4}needs: \[(.+)\]$/m)?.[1]
        .split(", ");
    expect(needsOf(SECOND)).toEqual(
      expect.arrayContaining(["repack-ios-phone", FIRST]),
    );
    expect(needsOf("build-ios-phone")).toEqual(
      expect.arrayContaining([FIRST, SECOND]),
    );
  });

  test.each([
    ["repack-ios-phone-unsigned", "1"],
    [FIRST, "2"],
    [SECOND, "3"],
    ["none", ""],
  ])("signs the IPA of %s", (source, artifact) => {
    const needs = Object.fromEntries(
      ["repack-ios-phone-unsigned", FIRST, SECOND].map((id, i) => [
        id,
        id === source
          ? { result: "success", outputs: { artifact_id: String(i + 1) } }
          : { result: "cancelled", outputs: { artifact_id: "" } },
      ]),
    );
    expect(evaluate("build-ios-phone", "UNSIGNED_ARTIFACT_ID", needs)).toBe(
      artifact,
    );
  });

  // An alias cannot drift from its anchor, unlike a copy of the steps.
  test("runs the steps of the first one", () => {
    const anchor = jobOf(FIRST).match(/^ {4}steps: &([\w-]+)$/m)?.[1];
    expect(anchor).toBeDefined();
    expect(jobOf(SECOND)).toMatch(new RegExp(`^ {4}steps: \\*${anchor}$`, "m"));
    expect(runnerOf(readWorkflow("build-apps.yml"), SECOND)).toBe(
      runnerOf(readWorkflow("build-apps.yml"), FIRST),
    );
  });
});

// By default the action installs its delete tool with a script it downloads on
// every run. GitHub answered 503 to that download and five jobs failed.
test("Free Disk Space deletes with rm, which every runner has", () => {
  const steps = workflowFiles.flatMap((file) =>
    withoutComments(readWorkflow(file))
      .split(/\n(?=[ \t]*- (?:name|uses|parallel):)/)
      .filter((step) => step.includes("uses: BRAINSia/free-disk-space@"))
      .map((step) => ({ file, step })),
  );
  expect(steps).not.toEqual([]);
  expect(
    steps
      .filter(({ step }) => !/^ +removalmode: rm$/m.test(step))
      .map(({ file }) => file),
  ).toEqual([]);
});

describe("notification.yml", () => {
  const patterns = listUnder(triggersOf("notification.yml"), "workflows");
  const followed = patterns.map((pattern) => pattern.replace(/\\(.)/g, "$1"));
  const answersAnother = (file: string) =>
    /^ {2}workflow_run:/m.test(triggersOf(file));

  test("follows what develop starts by itself", () => {
    const startedByDevelop = workflowFiles.filter(
      (file) =>
        !answersAnother(file) &&
        /^ {2}(schedule:|push:\n {4}branches: \[.*\bdevelop\b)/m.test(
          triggersOf(file),
        ),
    );
    expect(startedByDevelop).toContain("build-apps.yml");
    // A non-empty list here names the workflows to add to notification.yml.
    expect(
      startedByDevelop.map(nameOf).filter((name) => !followed.includes(name)),
    ).toEqual([]);
  });

  // A workflow that answers another one runs on develop for every pull request,
  // so following those fills the list of runs with skipped notifications.
  test("follows no workflow that answers another one", () => {
    const names = workflowFiles
      .filter((file) => !answersAnother(file))
      .map(nameOf);
    expect(followed.filter((name) => !names.includes(name))).toEqual([]);
  });

  // GitHub reads each entry as a glob pattern: an unescaped "+" repeats the
  // character before it, and the entry no longer matches its own workflow.
  test("escapes the pattern characters of each name", () => {
    expect(
      patterns.filter((pattern) =>
        /[*+?[\]!]/.test(pattern.replace(/\\./g, "")),
      ),
    ).toEqual([]);
  });

  // GitHub gives a fork's pull request no secret, so its ping can only fail.
  test("announces no pull request of a fork", () => {
    expect(readWorkflow("notification.yml")).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
  });
});

// The action reads its text as a template. An expression GitHub fills in
// becomes part of that template, so a title with a brace or a quote breaks the
// message: event values go through the action's own EVENT_PAYLOAD.
describe("the Discord messages", () => {
  const messages = workflowFiles.flatMap((file) =>
    withoutComments(readWorkflow(file))
      .split(/^ {6}- /m)
      .filter((step) => step.includes("uses: Ilshidur/action-discord@"))
      .map((step) => ({
        file,
        args: step.match(/^ {10}args: \|\n((?: {12}.*\n)+)/m)?.[1] ?? "",
      })),
  );

  test("are all read by this test", () => {
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.filter(({ args }) => !args)).toEqual([]);
  });

  test("take only the repository and the run from expressions", () => {
    const FIXED = ["github.repository", "github.run_id", "github.server_url"];
    expect(
      messages.flatMap(({ file, args }) =>
        [...args.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)]
          .map((match) => match[1])
          .filter((expression) => !FIXED.includes(expression))
          .map((expression) => `${file}: ${expression}`),
      ),
    ).toEqual([]);
  });
});

describe("retry-runner-acquisition.yml", () => {
  const namesIn = (list: string | undefined): string[] =>
    JSON.parse(list ?? "[]");
  const followed = namesIn(
    withoutComments(readWorkflow("retry-runner-acquisition.yml")).match(
      /^ {4}workflows: (\[.+\])$/m,
    )?.[1],
  );

  // A name no workflow answers to never fires: no error, no run.
  test("follows workflows that exist", () => {
    const names = workflowFiles.map(nameOf);
    expect(followed).not.toEqual([]);
    expect(followed.filter((name) => !names.includes(name))).toEqual([]);
  });

  // notification.yml stays quiet on a predicted retry and does not follow this
  // workflow, so a retry that breaks has nobody else to say so. A job that
  // times out is cancelled, not failed, and at job level failure() and
  // cancelled() both miss it: only the result of the job tells.
  test("pings Discord itself when the retry breaks", () => {
    const [, jobs] = withoutComments(
      readWorkflow("retry-runner-acquisition.yml"),
    ).split(/^jobs:\n/m);
    const [, retry, ping, ...others] = jobs.split(/^ {2}(?=[\w-]+:\s*$)/m);
    expect(others).toEqual([]);
    expect(retry).toMatch(/^retry:/);
    expect(ping).toMatch(/^ {4}needs: retry$/m);
    expect(ping).toContain(
      `if: \${{ always() && contains(fromJSON('["failure", "cancelled"]'), needs.retry.result) }}\n`,
    );
    expect(ping).toMatch(/^ {4}permissions: \{\}$/m);
    expect(ping).toContain("secrets.WEBHOOK_FAILED_JOB_URL");
    const action = /uses: Ilshidur\/action-discord@\w+/;
    expect(ping?.match(action)?.[0]).toBe(
      readWorkflow("notification.yml").match(action)?.[0],
    );
    // A Docker action: its image is built before the first step of its job, so
    // in the retry's own job a broken build would stop the re-run and the ping.
    expect(retry).not.toMatch(action);
  });

  // A workflow missing there pings Discord for a run that is being retried.
  test("follows the workflows notification.yml holds its ping for", () => {
    const held = readWorkflow("notification.yml").match(
      /RETRIED_WORKFLOW: \$\{\{ contains\(fromJSON\('(\[.+\])'\)/,
    )?.[1];
    expect(namesIn(held)).toEqual(followed);
  });
});

describe("conflict.yml", () => {
  /**
   * Whether a push to a pull request into develop starts the workflow. A
   * filter this cannot read counts as one that stops it.
   */
  const runsOnEveryPush = (workflow: string) => {
    const trigger = workflow.match(
      /^ {2}pull_request:\s*\n((?: {4}.*\n)*)/m,
    )?.[1];
    if (trigger === undefined) return false;
    // The list under a key, inline or one item a line; undefined without it.
    const listOf = (key: string) =>
      trigger.match(new RegExp(`^ {4}${key}:(.*(?:\\n {4,}- .*)*)`, "m"))?.[1];
    const [types, branches] = [listOf("types"), listOf("branches")];
    return (
      !/^ {4}(paths|paths-ignore|branches-ignore):/m.test(trigger) &&
      // Without a list, the default types include synchronize.
      (types === undefined || /\bsynchronize\b/.test(types)) &&
      (branches === undefined || /\bdevelop\b/.test(branches))
    );
  };

  // workflow_run names the workflow it follows by its display name, and a name
  // no workflow answers to never fires: no error, no run. The label is only
  // refreshed after a push if that workflow runs on every one of them.
  test("follows a workflow that runs on every push to a pull request", () => {
    const followed = (
      withoutComments(readWorkflow("conflict.yml")).match(
        /^ {2}workflow_run:\s*\n {4}workflows:\s*\[(.+)\]\s*$/m,
      )?.[1] ?? ""
    )
      .split(",")
      .map((name) => name.trim().replace(/^(["'])(.*)\1$/, "$2"))
      .filter(Boolean);
    const onEveryPush = workflowFiles
      .map((file) => withoutComments(readWorkflow(file)))
      .filter(runsOnEveryPush)
      .map((text) => text.match(/^name:\s*(.+?)\s*$/m)?.[1]);
    expect(followed).not.toEqual([]);
    expect(followed.filter((name) => !onEveryPush.includes(name))).toEqual([]);
  });

  const conflict = withoutComments(readWorkflow("conflict.yml"));

  // Five labelers ran at once on 2026-12-22, each asleep on its runner. A run
  // already going is left to finish: stopped between the label and the
  // comment, it would never post the comment.
  test("runs one at a time and lets the current run finish", () => {
    expect(conflict).toMatch(/^concurrency:$/m);
    expect(conflict).toMatch(/^ {2}cancel-in-progress: false$/m);
  });

  // A new run cancels the one waiting in its group. A run the job's `if` skips
  // has a group of its own, so it never cancels one that had work to do.
  test("keeps the runs it skips out of the shared group", () => {
    const condition = conflict.match(/^ {4}if: \$\{\{ (.+) \}\}$/m)?.[1];
    const group = conflict.match(/^ {2}group: \$\{\{ (.+) \}\}$/m)?.[1];
    expect(condition).toBeDefined();
    expect(group).toBeDefined();
    const evaluate = (expression: string | undefined, event: object) =>
      runInNewContext(expression ?? "", {
        github: {
          repository: "streamyfin/streamyfin",
          run_id: 42,
          event: {},
          ...event,
        },
      });
    const follows = (event: string) => ({
      event_name: "workflow_run",
      event: { workflow_run: { event } },
    });
    const push = { event_name: "push" };
    expect(evaluate(condition, push)).toBe(true);
    expect(evaluate(condition, follows("pull_request"))).toBe(true);
    expect(evaluate(condition, follows("merge_group"))).toBe(false);

    // The literal name: a group of `github.run_id` alone would also be equal on
    // both events here, and never shared on GitHub.
    const shared = "merge-conflict-labeler";
    expect(evaluate(group, push)).toBe(shared);
    expect(evaluate(group, follows("pull_request"))).toBe(shared);
    expect(evaluate(group, follows("merge_group"))).toBe(42);
  });

  test("cannot hold its runner for long", () => {
    const minutes = conflict.match(/^ {4}timeout-minutes: (\d+)$/m)?.[1];
    expect(Number(minutes)).toBeLessThanOrEqual(5);
  });
});

describe("prune-compile-caches.yml", () => {
  // It follows the workflow that saves the caches by its display name, and a
  // name no workflow answers to never fires: no error, no run.
  test("follows the builds of develop", () => {
    const trigger = triggersOf("prune-compile-caches.yml");
    expect(trigger).toContain(
      `    workflows: [${JSON.stringify(nameOf("build-apps.yml"))}]\n`,
    );
    expect(trigger).toMatch(/^ {4}types: \[completed\]$/m);
    expect(trigger).toMatch(/^ {4}branches: \[develop\]$/m);
  });

  describe("starts for", () => {
    const condition = withoutComments(
      readWorkflow("prune-compile-caches.yml"),
    ).match(/^ {4}if: (.+)$/m)?.[1];
    const starts = (event: string, head = "streamyfin/streamyfin") =>
      runInNewContext(condition ?? "undefined", {
        contains: (list: string[], item: string) => list.includes(item),
        fromJSON: JSON.parse,
        github: {
          repository: "streamyfin/streamyfin",
          event: {
            workflow_run: { event, head_repository: { full_name: head } },
          },
        },
      });

    // Each of them can build in full on develop, and saves its caches there.
    test.each(["push", "schedule", "workflow_dispatch"])(
      "a build of develop by %s",
      (event) => {
        expect(triggersOf("build-apps.yml")).toMatch(
          new RegExp(`^ {2}${event}:`, "m"),
        );
        expect(starts(event)).toBe(true);
      },
    );

    // The branch filter reads the name alone: a fork's pull request from a
    // branch named develop passes it.
    test("no pull request, not even from a fork's develop", () => {
      expect(starts("pull_request", "fork/streamyfin")).toBe(false);
      expect(starts("pull_request")).toBe(false);
      expect(starts("push", "fork/streamyfin")).toBe(false);
    });
  });

  // Its token can delete every cache of the repository.
  test("runs develop's script with no other right", () => {
    const [top, job] = withoutComments(
      readWorkflow("prune-compile-caches.yml"),
    ).split(/^jobs:\n/m);
    expect(top).toMatch(/^permissions: \{\}$/m);
    expect(
      job
        .match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1]
        .trim()
        .split(/\s*\n\s*/),
    ).toEqual(["contents: read", "actions: write"]);
    expect(job).toMatch(/^ {10}ref: develop$/m);
    expect(job).toMatch(/^ {10}persist-credentials: false$/m);
    expect(job).toMatch(
      /^ {8}run: bun scripts\/ci\/prune-compile-caches\.ts$/m,
    );
  });

  // A key that ends with the commit is saved again by every build. One the
  // script does not know would fill the 10 GB without a word.
  test("knows every cache key that ends with the commit", () => {
    const keys = [
      ...localActions.values(),
      ...workflowFiles.map((name) => withoutComments(readWorkflow(name))),
    ].flatMap((text) =>
      [...text.matchAll(/^ +key: (.*\$\{\{ github\.sha \}\})$/gm)].map(
        (match) => match[1],
      ),
    );
    expect(keys).not.toEqual([]);
    const saved = keys.map((key) =>
      key
        .replace(/\$\{\{ inputs\.key \}\}/, "ios-phone-unsigned")
        .replace(/\$\{\{ runner\.arch \}\}/, "ARM64")
        .replace(
          /\$\{\{ github\.sha \}\}/,
          "0123456789abcdef".repeat(3).slice(8),
        ),
    );
    expect(saved.filter((key) => !familyOf(key))).toEqual([]);
  });

  // It keeps one Gradle cache, so a commit must have one key. The install and the
  // prebuild write .gradle files of their own, which would make a second one.
  test("can keep one Gradle cache: every job reads it under the same key", () => {
    const jobs = workflowFiles.flatMap((name) =>
      withoutComments(readWorkflow(name))
        .split(/^ {2}(?=[\w-]+:\s*$)/m)
        .filter((job) => /^ +key: .*arch \}\}-gradle-/m.test(job))
        .map((job) => ({ name: `${name} ${job.split(":")[0]}`, job })),
    );
    expect(jobs.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "build-apps.yml build-android-phone",
        "build-apps.yml build-android-tv",
        "native-tests.yml android-unit",
        "e2e-tier1-android.yml maestro",
      ]),
    );
    const steps = jobs.map(
      ({ job }) =>
        job.match(
          /^ +path: \|\n(?: +~.*\n)+ +key: .*arch \}\}-gradle-.*\n/m,
        )?.[0],
    );
    expect(new Set(steps).size).toBe(1);
    expect(steps[0]).toBeDefined();
    expect(
      jobs
        .filter(
          ({ job }) =>
            job.search(/arch \}\}-gradle-/) > job.search(/bun install/),
        )
        .map(({ name }) => name),
    ).toEqual([]);
  });
});
