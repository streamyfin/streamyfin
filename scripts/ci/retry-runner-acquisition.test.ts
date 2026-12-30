import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ACQUISITION_FAILURE,
  API_TRIES,
  decideRetry,
  main,
  parseArgs,
  parseNeeds,
  supersededBy,
  unacquired,
} from "./retry-runner-acquisition";

// `gh` is the script's only way to reach GitHub, for API reads and the rerun alike.
jest.mock("node:child_process", () => ({ execFileSync: jest.fn() }));
// The pauses between tries, skipped.
jest.mock("node:timers/promises", () => ({ setTimeout: jest.fn() }));

const WORKFLOW = `
jobs:
  fingerprint:
    name: 🧬 Native Fingerprint
    steps: []
  build-ios-phone-unsigned:
    needs: [fingerprint, repack-ios-phone-unsigned]
    name: 🍎 Build iOS IPA (Phone - Unsigned)
    steps: []
  repack-ios-phone-unsigned:
    needs: fingerprint
    name: 🍎 Repack iOS IPA (Phone - Unsigned)
    steps: []
  build-ios-phone:
    needs: [fingerprint, repack-ios-phone, repack-ios-phone-unsigned, build-ios-phone-unsigned]
    name: 🍎 Build iOS IPA (Phone)
    steps: []
  build-android:
    needs: fingerprint
    name: 🤖 Build Android APK (Phone)
    steps: []
`;

const needs = parseNeeds(WORKFLOW);

const failureRun = {
  status: "completed",
  conclusion: "failure",
  run_attempt: 1,
  event: "pull_request",
  head_branch: "fix/a#b",
  head_sha: "abc",
  head_repository: { full_name: "fork/repo" },
};

const cancelledJob = (id: number, name: string) => ({
  id,
  name,
  status: "completed",
  conclusion: "cancelled",
  runner_id: null,
  runner_name: null,
  steps: [],
});

const failedJob = (id: number, name: string) => ({
  id,
  name,
  status: "completed",
  conclusion: "failure",
  runner_id: 3,
  runner_name: "runner",
  steps: [{ conclusion: "failure" }],
});

const successJob = (id: number, name: string) => ({
  id,
  name,
  status: "completed",
  conclusion: "success",
  runner_id: 3,
  runner_name: "runner",
  steps: [{ conclusion: "success" }],
});

const acquisitionNote = [
  { annotation_level: "failure", message: ACQUISITION_FAILURE },
];
const missingInput = "Neither unsigned phone job produced an IPA for signing.";

describe("parseNeeds", () => {
  it("maps display names to the display names of their needs", () => {
    expect(needs.get("🍎 Build iOS IPA (Phone)")).toEqual([
      "🧬 Native Fingerprint",
      "repack-ios-phone",
      "🍎 Repack iOS IPA (Phone - Unsigned)",
      "🍎 Build iOS IPA (Phone - Unsigned)",
    ]);
  });

  it("reads single-line needs without brackets", () => {
    expect(needs.get("🍎 Repack iOS IPA (Phone - Unsigned)")).toEqual([
      "🧬 Native Fingerprint",
    ]);
  });
});

describe("unacquired", () => {
  it("requires the acquisition annotation, not just missing runner fields", () => {
    const job = cancelledJob(1, "job");
    expect(unacquired(job, acquisitionNote)).toBe(true);
    expect(unacquired(job, [])).toBe(false);
    expect(
      unacquired(job, [
        { annotation_level: "warning", message: ACQUISITION_FAILURE },
      ]),
    ).toBe(false);
  });
});

describe("decideRetry", () => {
  const withNotes = (notes: Map<number, object[]>) => (id: number) =>
    (notes.get(id) ?? []) as { annotation_level?: string; message?: string }[];

  it("retries when the only failure is an unacquired job", () => {
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
    ];
    const decision = decideRetry(
      failureRun,
      jobs,
      withNotes(new Map([[2, acquisitionNote]])),
      needs,
    );
    expect(decision.retry).toBe(true);
  });

  it("does not retry a failed build with no unsuccessful needs", () => {
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      failedJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
    ];
    expect(
      decideRetry(failureRun, jobs, withNotes(new Map()), needs).retry,
    ).toBe(false);
  });

  it("does not trust a cancelled job without the acquisition annotation", () => {
    const jobs = [cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)")];
    expect(
      decideRetry(failureRun, jobs, withNotes(new Map()), needs).retry,
    ).toBe(false);
  });

  it("retries when a downstream job failed only because its input was never built", () => {
    // The sign job fails fast when the unsigned build is cancelled: it ran,
    // but its failure carries no information of its own.
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
      failedJob(3, "🍎 Build iOS IPA (Phone)"),
    ];
    const decision = decideRetry(
      failureRun,
      jobs,
      withNotes(
        new Map([
          [2, acquisitionNote],
          [3, [{ annotation_level: "failure", message: missingInput }]],
        ]),
      ),
      needs,
    );
    expect(decision.retry).toBe(true);
  });

  it("does not retry a compilation failure after the repack got no runner", () => {
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      cancelledJob(2, "🍎 Repack iOS IPA (Phone - Unsigned)"),
      failedJob(3, "🍎 Build iOS IPA (Phone - Unsigned)"),
    ];
    const decision = decideRetry(
      failureRun,
      jobs,
      withNotes(
        new Map([
          [2, acquisitionNote],
          [3, [{ annotation_level: "failure", message: "Compilation failed" }]],
        ]),
      ),
      needs,
    );
    expect(decision.retry).toBe(false);
  });

  it.each<[string, typeof acquisitionNote]>([
    ["no annotations", []],
    ["a warning", [{ annotation_level: "warning", message: missingInput }]],
    [
      "a partial match",
      [{ annotation_level: "failure", message: `Error: ${missingInput}` }],
    ],
    [
      "an unexpected IPA count",
      [
        {
          annotation_level: "failure",
          message: "Expected exactly one unsigned IPA.",
        },
      ],
    ],
  ])("does not retry a downstream failure with %s", (_, notes) => {
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
      failedJob(3, "🍎 Build iOS IPA (Phone)"),
    ];
    const decision = decideRetry(
      failureRun,
      jobs,
      withNotes(
        new Map([
          [2, acquisitionNote],
          [3, notes],
        ]),
      ),
      needs,
    );
    expect(decision.retry).toBe(false);
  });

  it("does not retry a downstream failure whose needs all succeeded", () => {
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      successJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
      failedJob(3, "🍎 Build iOS IPA (Phone)"),
    ];
    expect(
      decideRetry(failureRun, jobs, withNotes(new Map()), needs).retry,
    ).toBe(false);
  });

  it("does not retry when an unrelated job failed for real alongside an unacquired one", () => {
    const jobs = [
      successJob(1, "🧬 Native Fingerprint"),
      cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
      failedJob(4, "🤖 Build Android APK (Phone)"),
    ];
    expect(
      decideRetry(
        failureRun,
        jobs,
        withNotes(new Map([[2, acquisitionNote]])),
        needs,
      ).retry,
    ).toBe(false);
  });

  // Run 52549070642: only tvOS got no Mac, and the re-run started 16 seconds
  // before the entry merged. With the phone build's first try among the failed
  // jobs, it would have put the required signing check back to pending.
  it("leaves a merge queue entry alone", () => {
    const jobs = [
      cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)"),
      successJob(3, "🍎 Build iOS IPA (Phone - Unsigned, second try)"),
      successJob(4, "🍎 Build iOS IPA (Phone)"),
    ];
    const decide = (event: string) =>
      decideRetry(
        { ...failureRun, event },
        jobs,
        withNotes(new Map([[2, acquisitionNote]])),
        needs,
      );
    expect(decide("merge_group").retry).toBe(false);
    expect(decide("merge_group").reason).toContain("merge queue");
    expect(decide("push").retry).toBe(true);
  });

  it("stops at the attempt limit", () => {
    const jobs = [cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)")];
    const decision = decideRetry(
      { ...failureRun, run_attempt: 4 },
      jobs,
      withNotes(new Map([[2, acquisitionNote]])),
      needs,
    );
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain("limit");
  });

  it("does nothing when no job was unsuccessful", () => {
    const jobs = [successJob(1, "🧬 Native Fingerprint")];
    expect(
      decideRetry(failureRun, jobs, withNotes(new Map()), needs).retry,
    ).toBe(false);
  });
});

describe("parseArgs", () => {
  it("reads the run id and attempt", () => {
    expect(parseArgs(["10", "1"])).toEqual({
      runId: "10",
      attempt: "1",
      check: false,
    });
  });

  it("accepts --check in any position", () => {
    expect(parseArgs(["--check", "10", "1"]).check).toBe(true);
    expect(parseArgs(["10", "1", "--check"]).check).toBe(true);
  });

  it("rejects an unknown option instead of re-running", () => {
    expect(() => parseArgs(["10", "1", "--chekc"])).toThrow("Unknown option");
  });

  it("rejects missing positionals", () => {
    expect(() => parseArgs(["10"])).toThrow("Usage");
  });

  it("rejects extra positionals instead of dropping them", () => {
    expect(() => parseArgs(["10", "1", "check"])).toThrow("Usage");
  });

  it.each(["", " ", "0", "01", "-1", "1.5", "abc"])(
    "rejects %p as a run id or attempt",
    (value) => {
      expect(() => parseArgs(["10", value, "--check"])).toThrow("Usage");
      expect(() => parseArgs([value, "1", "--check"])).toThrow("Usage");
    },
  );
});

describe("supersededBy", () => {
  it("is true only for a strictly newer attempt", () => {
    expect(supersededBy(2, "1")).toBe(true);
    expect(supersededBy(1, "1")).toBe(false);
    expect(supersededBy(1, "2")).toBe(false);
    expect(supersededBy(undefined, "1")).toBe(false);
  });
});

describe("main", () => {
  const { argv, env } = process;
  let directory: string;
  let output: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "retry-runner-"));
    output = join(directory, "output");
    process.env = {
      ...env,
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_OUTPUT: output,
    };
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    process.argv = argv;
    process.env = env;
    jest.mocked(console.log).mockRestore();
    rmSync(directory, { recursive: true, force: true });
  });

  const start = (...options: string[]) => {
    process.argv = ["bun", "retry-runner-acquisition.ts", "10", "1"];
    process.argv.push(...options);
    return main();
  };

  /** What execFileSync throws when gh exits 1. */
  const ghError = (stderr: string) =>
    Object.assign(new Error("Command failed: gh"), { status: 1, stderr });

  const badGateway = "gh: Server Error (HTTP 502)\n";

  type Answers = {
    /** The attempt each read of the run finds; the last one repeats. */
    runAttempts?: number[];
    notes?: object[];
    /** What gh prints for each failed read of the jobs, before it answers. */
    jobsErrors?: string[];
    /** The same for the re-run request. */
    rerunErrors?: string[];
    /** Fields of the run that differ from failureRun. */
    run?: object;
    /** The commit the run's branch is at, undefined once it is deleted. */
    branchHead?: string;
  };

  const answerGh = ({
    runAttempts = [1],
    notes = acquisitionNote,
    jobsErrors = [],
    rerunErrors = [],
    run = {},
    ...rest
  }: Answers) => {
    const branchHead = "branchHead" in rest ? rest.branchHead : "abc";
    const attempts = [...runAttempts];
    const failures = { jobs: [...jobsErrors], rerun: [...rerunErrors] };
    const failNext = (call: keyof typeof failures) => {
      const stderr = failures[call].shift();
      if (stderr !== undefined) throw ghError(stderr);
    };
    jest.mocked(execFileSync).mockImplementation((_file, args) => {
      const [command, path] = args as string[];
      if (command !== "api") {
        failNext("rerun");
        return "";
      }
      if (path.includes("/annotations?")) return JSON.stringify(notes);
      if (path.includes("/jobs?")) {
        failNext("jobs");
        const jobs = [cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)")];
        return JSON.stringify({ jobs });
      }
      if (path.includes("/contents/")) {
        const content = Buffer.from(WORKFLOW).toString("base64");
        return JSON.stringify({ content });
      }
      if (path.includes("/git/ref/heads/")) {
        if (!branchHead) throw ghError("gh: Not Found (HTTP 404)\n");
        return JSON.stringify({ object: { sha: branchHead } });
      }
      const runAttempt = attempts.length > 1 ? attempts.shift() : attempts[0];
      return JSON.stringify({ ...failureRun, ...run, run_attempt: runAttempt });
    });
  };

  const callsWith = (part: string) =>
    jest
      .mocked(execFileSync)
      .mock.calls.filter(([, args]) => args?.some((arg) => arg.includes(part)))
      .length;

  it.each<[string, number, object[], string]>([
    ["true for a runner acquisition failure", 1, acquisitionNote, "true"],
    ["false for a real failure", 1, [], "false"],
    ["true when a newer attempt owns the result", 2, [], "true"],
  ])(
    "reports %s and re-runs nothing with --check",
    async (_, runAttempt, notes, retry) => {
      answerGh({ runAttempts: [runAttempt], notes });

      await start("--check");

      expect(readFileSync(output, "utf8")).toBe(`retry=${retry}\n`);
      expect(callsWith("rerun")).toBe(0);
    },
  );

  it("reads the branch of a fork in the fork", async () => {
    answerGh({});

    await start();

    expect(callsWith("repos/fork/repo/git/ref/heads/fix/a%23b")).toBe(1);
    expect(callsWith("rerun")).toBe(1);
  });

  // A re-run shares the concurrency group of the newer run and cancels it.
  it.each<[string, Answers]>([
    ["a pull request pushed again", { branchHead: "def" }],
    ["a branch that is gone", { branchHead: undefined }],
    ["a fork that is gone", { run: { head_repository: null } }],
    ["develop, moved on", { run: { event: "push" }, branchHead: "def" }],
  ])("does not re-run %s, nor ask for a ping", async (_, answers) => {
    answerGh(answers);

    await start();
    await start("--check");

    expect(callsWith("rerun")).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("retry=true\n");
  });

  it("still asks for a ping when a replaced commit failed for real", async () => {
    answerGh({ notes: [], run: { event: "push" }, branchHead: "def" });

    await start("--check");

    expect(readFileSync(output, "utf8")).toBe("retry=false\n");
  });

  // No push repeats the weekly full build, nor a run somebody asked for.
  it.each(["schedule", "workflow_dispatch"])(
    "re-runs a %s run after its branch moved on",
    async (event) => {
      answerGh({ run: { event }, branchHead: "def" });

      await start();

      expect(callsWith("rerun")).toBe(1);
    },
  );

  it("fails when the branch cannot be read", async () => {
    answerGh({});
    const answer = jest.mocked(execFileSync).getMockImplementation();
    const stderr = "gh: Forbidden (HTTP 403)\n";
    jest.mocked(execFileSync).mockImplementation((file, args) => {
      if (args?.[1]?.includes("/git/ref/heads/")) throw ghError(stderr);
      return answer?.(file, args) ?? "";
    });

    await expect(start()).rejects.toMatchObject({ stderr });

    expect(callsWith("rerun")).toBe(0);
  });

  // Run 51158507918: one 502 on the job list lost the re-run.
  it.each([
    ["a 502", badGateway],
    ["a 503 without a message", "gh: HTTP 503\n"],
    ["a failed DNS lookup", "error connecting to api.github.com\n"],
    [
      "a refused connection",
      'Get "https://api.github.com/x": dial tcp: connect: connection refused\n',
    ],
    ["an answer cut short", "unexpected EOF\n"],
  ])("reads again after %s", async (_, stderr) => {
    answerGh({ jobsErrors: [stderr] });

    await start();

    expect(callsWith("/jobs?")).toBe(2);
    expect(delay).toHaveBeenCalledTimes(1);
    expect(callsWith("rerun")).toBe(1);
  });

  it("gives up on a read that keeps failing", async () => {
    answerGh({ jobsErrors: Array(API_TRIES).fill(badGateway) });

    await expect(start()).rejects.toMatchObject({ stderr: badGateway });

    expect(callsWith("/jobs?")).toBe(API_TRIES);
    expect(callsWith("rerun")).toBe(0);
  });

  it.each(["gh: Not Found (HTTP 404)\n", "gh: Forbidden (HTTP 403)\n"])(
    "does not read again after %p",
    async (stderr) => {
      answerGh({ jobsErrors: [stderr] });

      await expect(start()).rejects.toMatchObject({ stderr });

      expect(callsWith("/jobs?")).toBe(1);
    },
  );

  const rerunBadGateway =
    "failed to rerun: HTTP 502: Server Error (https://api.github.com/x)\n";

  it("does not ask twice for a re-run GitHub started despite its 502", async () => {
    answerGh({ runAttempts: [1, 2], rerunErrors: [rerunBadGateway] });

    await start();

    expect(callsWith("rerun")).toBe(1);
  });

  it("asks again when the run is still at the failed attempt", async () => {
    answerGh({ rerunErrors: [rerunBadGateway] });

    await start();

    expect(callsWith("rerun")).toBe(2);
  });

  it("does not ask again once the branch moved during the pause", async () => {
    answerGh({ rerunErrors: [rerunBadGateway] });
    jest
      .mocked(delay)
      .mockImplementationOnce(async () => answerGh({ branchHead: "def" }));

    await start();

    expect(delay).toHaveBeenCalledTimes(1);
    expect(callsWith("rerun")).toBe(1);
  });

  it("fails on a refused re-run without asking again", async () => {
    const stderr = "run 10 cannot be rerun; Resource not accessible\n";
    answerGh({ rerunErrors: [stderr] });

    await expect(start()).rejects.toMatchObject({ stderr });

    expect(callsWith("rerun")).toBe(1);
  });
});
