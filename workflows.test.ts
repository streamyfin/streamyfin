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

// The Cast API: the library, the receiver constants, and the module's own cast
// API, meant to take over from the library.
const CAST_PACKAGE = "react-native-google-cast";
const CAST_SOURCES = ["constants/Cast", "modules/mpv-player/src/cast"];

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
// Specs and test doubles never reach the APK the smoke flow drives.
const SPEC_OR_DOUBLE = /\.(test|perf-test)\.[cm]?[jt]sx?$|^test-utils\//;
// The specifier of an import, an export from, an import() or a require().
const IMPORT = /\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g;

const isCastSource = (path: string) =>
  CAST_SOURCES.some(
    (source) =>
      path === source ||
      path.startsWith(`${source}/`) ||
      path.startsWith(`${source}.`),
  );

const importsCastApi = (file: string, specifier: string) => {
  if (specifier.startsWith("@/")) return isCastSource(specifier.slice(2));
  if (specifier.startsWith(".")) {
    return isCastSource(posix.join(posix.dirname(file), specifier));
  }
  return specifier === CAST_PACKAGE || specifier.startsWith(`${CAST_PACKAGE}/`);
};

/**
 * Whether `file`, whose text is `source`, is part of the Cast API or imports
 * it.
 */
const usesCastApi = (file: string, source: string) =>
  isCastSource(file) ||
  [...source.matchAll(IMPORT)].some(([, specifier]) =>
    importsCastApi(file, specifier),
  );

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

/** The source files among `files` that use the Cast API. */
const castCodeIn = (files: string[]) =>
  files.filter((file) => {
    const source = sourceOf(file);
    return source !== undefined && usesCastApi(file, source);
  });

/** The source files among `files` that carry one of the test ids `ids`. */
const screensDrivenBy = (ids: string[], files: string[]) =>
  files.filter((file) => {
    const source = sourceOf(file);
    return (
      source !== undefined &&
      ids.some((id) => source.includes(`testID='${id}'`))
    );
  });

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the filter counts `file` under `rule`. dorny/paths-filter matches
 * with picomatch and `dot: true`, which compares the two strings first and
 * then reads the rule as a glob. Of the glob syntax only `*` and `**` are
 * modelled; the spelling test below fails on the rest.
 */
const matches = (rule: string, file: string) => {
  if (rule === file) return true;
  const segments = rule.split("/");
  const pattern = segments
    .map((segment, index) => {
      const last = index === segments.length - 1;
      if (segment === "**") return last ? ".*" : "(?:[^/]*/)*";
      const name = segment.split("*").map(escapeRegExp).join("[^/]*");
      return last ? name : `${name}/`;
    })
    .join("");
  return new RegExp(`^${pattern}$`).test(file);
};

// picomatch reads ( ) [ ] { } ? ! + @ as glob syntax: `app/(auth)/**` matches
// app/auth/, not the route group. A rule that is a path of the repository is
// safe, the string comparison matches it first.
const GLOB_SYNTAX = /[()[\]{}?!+@]/;

// Free disk space, dependencies, prebuild and the APK build: about 28 minutes
// when the APK held three architectures, and the throwaway server for the sheet
// flow, about 3 more. It holds one now; the bound stays, for a run without caches.
const MINUTES_BEFORE_THE_EMULATOR = 33;

describe("e2e-tier1-android.yml", () => {
  const workflow = readWorkflow("e2e-tier1-android.yml");

  describe("the cast filter", () => {
    // The emulator job costs half an hour, so it runs only on pull requests
    // that touch cast code. The first filter named a components/cast/ that
    // never existed and missed JellyfinCastStopReporter, which every launch on
    // a phone mounts: a change there would have skipped the smoke flow.
    const rules = listUnder(workflow, "cast");
    const files = repositoryFiles();
    const castCode = castCodeIn(files);

    test("runs on its own workflow", () => {
      expect(rules).toContain(".github/workflows/e2e-tier1-android.yml");
    });

    // The TV font size rule's test writes a probe under components/tv/ and
    // removes it, and Jest runs the two files at once: the walk listed the
    // probe, then reading it failed with ENOENT (seen 2026-11-03).
    test("passes over a file removed between the walk and its read", () => {
      expect(castCodeIn(["components/tv/.lint-probe-gone/Probe.tsx"])).toEqual(
        [],
      );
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

    test("covers every file that uses the Cast API", () => {
      // A non-empty list here names the files to add to the filter.
      expect(
        castCode.filter((file) => !rules.some((rule) => matches(rule, file))),
      ).toEqual([]);
    });

    test("covers the screens the flows drive", () => {
      // The flows find their screens by test ids: a change to one of those
      // screens would otherwise skip the flows that depend on it. The flows
      // are the ones the emulator steps run, whatever suite they belong to.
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
      // A non-empty list here names ids no screen has: a typo, or a test id
      // the flow needs and the screen lost.
      expect(
        ids.filter((id) => screensDrivenBy([id], files).length === 0),
      ).toEqual([]);
      const screens = screensDrivenBy(ids, files);
      expect(screens).not.toEqual([]);
      expect(
        screens.filter((file) => !rules.some((rule) => matches(rule, file))),
      ).toEqual([]);
    });

    test("names only rules that match a file", () => {
      // A non-empty list here names rules left behind by a typo or a move.
      expect(
        rules.filter((rule) => !files.some((file) => matches(rule, file))),
      ).toEqual([]);
    });

    test("leaves out the player module's iOS code, and nothing else of it", () => {
      // The Swift code cannot change what the Android emulator shows. tests/
      // holds a standalone Swift check: an Android test added there fails here.
      const moduleFiles = files.filter((file) =>
        file.startsWith("modules/mpv-player/"),
      );
      const isIosOnly = (file: string) =>
        file.startsWith("modules/mpv-player/ios/") || file.endsWith(".swift");
      const isCounted = (file: string) =>
        rules.some((rule) => matches(rule, file));
      expect(moduleFiles.some(isIosOnly)).toBe(true);
      expect(
        moduleFiles.filter((file) => isIosOnly(file) && isCounted(file)),
      ).toEqual([]);
      expect(
        moduleFiles.filter((file) => !isIosOnly(file) && !isCounted(file)),
      ).toEqual([]);
    });

    test("spells its globs the way the filter reads them", () => {
      expect(
        rules.filter((rule) => GLOB_SYNTAX.test(rule) && !files.includes(rule)),
      ).toEqual([]);
    });

    test.each([
      [
        "the library",
        "components/cast/OutputButton.tsx",
        'import { CastButton } from "react-native-google-cast";',
      ],
      [
        "the library through require",
        "app/_layout.tsx",
        'const GoogleCast = require("react-native-google-cast");',
      ],
      [
        "the receiver constants",
        "services/audio/castOutput.ts",
        'import { RECEIVER_LOAD_TIMEOUT_MS } from "@/constants/Cast";',
      ],
      [
        "the module's cast API",
        "components/cast/OutputButton.tsx",
        'import { presentOutputPicker } from "@/modules/mpv-player/src/cast";',
      ],
      [
        "the module's cast API from inside the module",
        "modules/mpv-player/src/index.ts",
        'export * from "./cast/session";',
      ],
    ])("counts a file that imports %s", (_, file, source) => {
      expect(usesCastApi(file, source)).toBe(true);
    });

    test("does not count a file that imports a namesake", () => {
      expect(
        usesCastApi(
          "components/Casting.tsx",
          'import { CASTING } from "@/constants/Casting";',
        ),
      ).toBe(false);
    });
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
  skip?: string;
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
        skip: "false",
      },
      { entries: ["pr-number"], files: ["pr-number"], skip: "true" },
    ],
    invalid: [
      [
        "an extra entry",
        ["control.json", "output.json", "pr-number", "node_modules/.bin/bun"],
      ],
      ["the legacy shape", ["output.json", "pr-number"]],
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
    ({ entries, files, skip }) => {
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
        expect(output).toBe(skip === undefined ? "" : `skip=${skip}\n`);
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

describe("perf.yml", () => {
  const workflow = withoutComments(readWorkflow("perf.yml"));

  test("gates measurement on performance-relevant changes or the perf label", () => {
    const gate = runOf(
      readWorkflow("perf.yml"),
      "🚦 Check whether performance measurement is needed",
    );
    const list = gate.match(/pathspecs=\(\n([\s\S]*?)\n\s*\)/)?.[1];
    expect(list).toBeDefined();
    const pathspecs = (list ?? "")
      .split("\n")
      .map((line) => line.trim().replace(/^'(.*)'$/, "$1"))
      .map((pathspec) => pathspec.replace(/^:\(glob\)/, ""));
    expect(pathspecs).toEqual([
      "app/**",
      "components/**",
      "hooks/**",
      "providers/**",
      "services/**",
      "utils/**",
      "constants/**",
      "modules/**",
      "i18n*",
      "test-utils/**",
      "**/*.perf-test.*",
      "jest.config.js",
      "jest.perf.config.js",
      "babel.config.js",
      "tsconfig*.json",
      "scripts/reassure-*.ts",
      "package.json",
      "bun.lock",
      "patches/**/*.patch",
      ".github/workflows/perf*.yml",
    ]);
    expect(workflow).toContain(
      "types: [opened, synchronize, reopened, labeled]",
    );
    expect(workflow).toContain(
      "contains(github.event.pull_request.labels.*.name, 'perf')",
    );
  });

  test("does not let another label cancel or start a perf measurement", () => {
    expect(workflow).toContain(
      "if: github.event.action != 'labeled' || github.event.label.name == 'perf'",
    );
    expect(workflow).toContain(
      "github.event.action == 'labeled' && github.event.label.name != 'perf' && format('-{0}', github.run_id)",
    );
  });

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

  test("skips checkout, rendering and commenting for a measurement-free artifact", () => {
    const condition =
      "if: steps.check.outputs.number && steps.unpack.outputs.skip != 'true'";
    for (const name of [
      "🛒 Checkout default branch",
      "🍞 Setup Bun",
      "✍️ Render the comment",
      "🏷️ Adopt legacy performance comment",
      "💬 Comment on the PR",
    ]) {
      expect(workflow).toContain(`- name: ${name}\n        ${condition}`);
    }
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
});

/** The `on:` block of a workflow, without its comments. */
const triggersOf = (name: string) =>
  withoutComments(readWorkflow(name)).match(/^on:\n(?:(?: .*)?\n)+/m)?.[0] ??
  "";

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
