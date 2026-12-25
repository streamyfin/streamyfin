import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACQUISITION_FAILURE,
  decideRetry,
  main,
  parseArgs,
  parseNeeds,
  supersededBy,
  unacquired,
} from "./retry-runner-acquisition";

// `gh` is the script's only way to reach GitHub, for API reads and the rerun alike.
jest.mock("node:child_process", () => ({ execFileSync: jest.fn() }));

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

describe("main --check", () => {
  const { argv, env } = process;
  let directory: string;
  let output: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "retry-runner-"));
    output = join(directory, "output");
    process.argv = ["bun", "retry-runner-acquisition.ts", "10", "1", "--check"];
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

  const answerGh = (runAttempt: number, notes: object[]) =>
    jest.mocked(execFileSync).mockImplementation((_file, args) => {
      const [command, path] = args as string[];
      if (command !== "api") return "";
      if (path.includes("/annotations?")) return JSON.stringify(notes);
      if (path.includes("/jobs?")) {
        const jobs = [cancelledJob(2, "🍎 Build iOS IPA (Phone - Unsigned)")];
        return JSON.stringify({ jobs });
      }
      if (path.includes("/contents/")) {
        const content = Buffer.from(WORKFLOW).toString("base64");
        return JSON.stringify({ content });
      }
      return JSON.stringify({ ...failureRun, run_attempt: runAttempt });
    });

  it.each<[string, number, object[], string]>([
    ["true for a runner acquisition failure", 1, acquisitionNote, "true"],
    ["false for a real failure", 1, [], "false"],
    ["true when a newer attempt owns the result", 2, [], "true"],
  ])("reports %s and re-runs nothing", (_, runAttempt, notes, retry) => {
    answerGh(runAttempt, notes);

    main();

    expect(readFileSync(output, "utf8")).toBe(`retry=${retry}\n`);
    expect(execFileSync).not.toHaveBeenCalledWith(
      "gh",
      expect.arrayContaining(["rerun"]),
      expect.anything(),
    );
  });
});
