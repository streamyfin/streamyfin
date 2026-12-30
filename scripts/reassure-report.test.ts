import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildFailureReport,
  buildReport,
  CONTROL_MARGIN,
  type ComparedEntry,
  HIGH_VARIANCE_CV,
  MAX_COMMENT_LENGTH,
  MAX_ENTRIES_PER_SECTION,
  MAX_SCENARIO_NAME_LENGTH,
  parseReassureOutput,
  type ReassureOutput,
} from "./reassure-report";

const entry = (
  name: string,
  baseline: number,
  current: number,
  overrides: Record<string, unknown> = {},
): ComparedEntry => ({
  name,
  baseline: { meanDuration: baseline, meanCount: 7 },
  current: { meanDuration: current, meanCount: 7 },
  durationDiff: current - baseline,
  relativeDurationDiff: (current - baseline) / baseline,
  isDurationDiffSignificant: true,
  countDiff: 0,
  ...(overrides as Partial<ComparedEntry>),
});

const output = (overrides: Partial<ReassureOutput>): ReassureOutput => ({
  significant: [],
  meaningless: [],
  countChanged: [],
  added: [],
  removed: [],
  ...overrides,
});

const hash = (prefix: string) => `${prefix}${"a".repeat(40 - prefix.length)}`;

describe("buildReport", () => {
  it("does not flag a sub millisecond wobble on a small scenario", () => {
    // Reassure shows this as +12.8% 🔴.
    const report = buildReport(
      output({ significant: [entry("TVUserCard", 2.6, 2.95)] }),
    );
    expect(report).not.toContain("🔴 ");
    expect(report).toContain("✅ No regressions");
  });

  it("does not flag a few percent on a large noisy scenario", () => {
    // Reassure shows this as +5.4% 🔴, with a 6% run to run spread.
    const report = buildReport(
      output({ significant: [entry("Video Player Controls", 101, 106.4)] }),
    );
    expect(report).toContain("✅ No regressions");
  });

  it("promotes a large enough duration change past the lower relative floor", () => {
    const report = buildReport(
      output({ significant: [entry("Wide library grid", 182.2, 172.3)] }),
    );
    expect(report).toContain("✅ No regressions · 🟢 1 improvement");
    expect(report).toContain("#### Duration improvements");
    expect(report).toContain(
      "| ` Wide library grid ` | 182.2 | 172.3 | -9.9 | -5% |",
    );
  });

  it("folds notable sub-threshold changes into a collapsed section", () => {
    const report = buildReport(
      output({
        significant: [
          entry("Small but significant", 100, 105),
          entry("CardRow", 7.6, 6.9),
        ],
        meaningless: [
          entry("Unconfirmed large", 100, 111, {
            isDurationDiffSignificant: false,
          }),
          entry("TVUserCard", 2.6, 2.95, {
            isDurationDiffSignificant: false,
          }),
        ],
      }),
    );
    expect(report).toContain("✅ No regressions");
    expect(report).toContain(
      "<summary>Other notable changes (2 scenarios)</summary>",
    );
    expect(report).toContain(
      "| ` Small but significant ` | 100.0 | 105.0 | +5.0 | +5% |",
    );
    expect(report).toContain(
      "| ` Unconfirmed large ` | 100.0 | 111.0 | +11.0 | +11% |",
    );
    expect(report.indexOf("Unconfirmed large")).toBeLessThan(
      report.indexOf("Small but significant"),
    );
    expect(report).not.toContain("CardRow");
    expect(report).not.toContain("TVUserCard");
    expect(report).toContain(
      "4 scenarios compared · 2 scenarios within noise.",
    );
  });

  it("flags a regression past both floors", () => {
    const report = buildReport(
      output({ significant: [entry("LibraryPage", 100, 130)] }),
    );
    expect(report).toContain("🔴 1 regression");
    expect(report).toContain("LibraryPage");
  });

  it("flags more renders and credits fewer in the same verdict", () => {
    const report = buildReport(
      output({
        countChanged: [
          entry("Grew", 5, 5, { countDiff: 2 }),
          entry("Shrank", 5, 5, { countDiff: -3 }),
        ],
      }),
    );
    expect(report).toContain("🔴 1 regression · 🟢 1 improvement");
    expect(report).toContain("Fewer renders");
  });

  it("keeps a real improvement and drops a negligible one", () => {
    const report = buildReport(
      output({
        significant: [entry("CardGrid", 170, 42), entry("CardRow", 7.6, 6.9)],
      }),
    );
    expect(report).toContain("✅ No regressions · 🟢 1 improvement");
    expect(report).toContain("CardGrid");
    expect(report).not.toContain("CardRow");
  });

  it("summarizes regressions and improvements in one heading", () => {
    const report = buildReport(
      output({
        significant: [entry("Faster", 100, 50), entry("Slower", 100, 150)],
      }),
    );
    expect(report).toContain(
      "### 🐢 Performance: 🔴 1 regression · 🟢 1 improvement",
    );
  });

  it("never prints a render issue", () => {
    const report = buildReport(
      output({
        meaningless: [
          entry("Card", 3, 3, {
            current: {
              meanDuration: 3,
              meanCount: 7,
              issues: { initialUpdateCount: 1, redundantUpdates: [2, 3] },
            },
          }),
        ],
      }),
    );
    expect(report).not.toMatch(/redundant|initial/i);
  });

  it("annotates a duration row when its render count changed", () => {
    const report = buildReport(
      output({
        significant: [
          entry("Noisy renders", 100, 130, {
            countDiff: 2,
            stability: { current: HIGH_VARIANCE_CV + 0.01 },
          }),
        ],
      }),
    );
    expect(report).toContain("| ` Noisy renders ` ⚠️ (+2 renders) |");
  });

  it("puts the unit in the header, not in every cell", () => {
    const report = buildReport(
      output({ significant: [entry("LibraryPage", 100, 130)] }),
    );
    expect(report).toContain(
      "| ` LibraryPage ` | 100.0 | 130.0 | +30.0 | +30% |",
    );
  });

  it("lists the largest change first", () => {
    const report = buildReport(
      output({
        significant: [entry("Small", 20, 25), entry("Large", 20, 40)],
      }),
    );
    expect(report.indexOf("Large")).toBeLessThan(report.indexOf("Small"));
  });

  it("shows improvements directly open instead of folded away", () => {
    const report = buildReport(
      output({
        significant: [entry("Faster", 100, 50), entry("Slower", 100, 150)],
      }),
    );
    expect(report).not.toContain("<details>");
    expect(report).not.toContain("<summary>");
    expect(report.indexOf("Slower")).toBeLessThan(report.indexOf("Faster"));
    expect(report).toContain("#### Duration improvements");
  });

  it("shows fewer renders directly open instead of folded away", () => {
    const report = buildReport(
      output({
        countChanged: [
          entry("Shrank", 5, 5, {
            current: { meanDuration: 5, meanCount: 5 },
            countDiff: -2,
          }),
        ],
      }),
    );
    expect(report).not.toContain("<details>");
    expect(report).toContain("#### Fewer renders");
    expect(report).toContain("| ` Shrank ` | 7 | 5 | -2 |");
  });

  it("reads a zero baseline without producing an infinite ratio", () => {
    const zero = entry("Zero baseline", 0, 2, {
      current: { meanDuration: 2, meanCount: 5 },
      relativeDurationDiff: null,
      countDiff: -2,
    });
    const report = buildReport(
      output({
        significant: [zero, entry("Unrelated regression", 100, 130)],
        countChanged: [zero],
      }),
    );
    expect(report).toContain("🔴 1 regression · 🟢 1 improvement");
    expect(report).toContain("| ` Zero baseline ` | 7 | 5 | -2 |");
    expect(report).toContain("Unrelated regression");
    expect(report).not.toContain("Infinity");
  });

  it("names the commits by short hash", () => {
    const report = buildReport(
      output({
        metadata: {
          baseline: { branch: "HEAD", commitHash: hash("504d3965") },
          current: { branch: "HEAD", commitHash: hash("468d3317") },
        },
      }),
    );
    expect(report).toContain("`504d396` → `468d331`");
    expect(report).not.toContain("HEAD");
  });

  it("names the pull request head and merge commit when a head SHA is provided", () => {
    const report = buildReport(
      output({
        metadata: {
          baseline: { branch: "HEAD", commitHash: hash("504d3965") },
          current: { branch: "HEAD", commitHash: hash("468d3317") },
        },
      }),
      { headSha: hash("abcdef12").toUpperCase() },
    );
    expect(report).toContain("`504d396` → `abcdef1` (merge `468d331`)");
  });

  it("omits the merge commit when the head SHA is the measured commit", () => {
    const report = buildReport(
      output({
        metadata: {
          baseline: { branch: "HEAD", commitHash: hash("504d3965") },
          current: { branch: "HEAD", commitHash: hash("468d3317") },
        },
      }),
      { headSha: hash("468d3317") },
    );
    expect(report).toContain("`504d396` → `468d331`");
    expect(report).not.toContain("merge");
  });

  it.each(["abc123", "not-a-commit-hash", "g".repeat(7), "a".repeat(41)])(
    "rejects invalid head SHA %s",
    (headSha) => {
      expect(() => buildReport(output({}), { headSha })).toThrow(
        new Error("--head-sha must be a 7 to 40 character hex commit hash"),
      );
    },
  );

  it("flags a duration row whose Reassure stability is high", () => {
    const report = buildReport(
      output({
        significant: [
          entry("Noisy", 100, 130, {
            stability: { current: HIGH_VARIANCE_CV + 0.01 },
          }),
        ],
      }),
    );
    expect(report).toContain("| ` Noisy ` ⚠️ |");
    expect(report).toContain("run-to-run duration spread");
  });

  it("falls back to standard deviation over mean duration for variance", () => {
    const report = buildReport(
      output({
        significant: [
          entry("Noisy", 100, 130, {
            baseline: {
              meanDuration: 100,
              meanCount: 7,
              stdevDuration: 20,
            },
          }),
        ],
      }),
    );
    expect(report).toContain("| ` Noisy ` ⚠️ |");
  });

  it("flags high variance on an added scenario's duration row", () => {
    const report = buildReport(
      output({
        added: [
          {
            name: "Added noisy",
            current: { meanDuration: 20, meanCount: 7 },
            stability: { current: HIGH_VARIANCE_CV + 0.01 },
          },
        ],
      }),
    );
    expect(report).toContain("| ` Added noisy ` ⚠️ | 20.0 |");
  });

  it("does not flag duration variance at or below the threshold", () => {
    const report = buildReport(
      output({
        significant: [
          entry("Steady", 100, 130, {
            stability: {
              baseline: HIGH_VARIANCE_CV,
              current: HIGH_VARIANCE_CV - 0.01,
            },
          }),
        ],
      }),
    );
    expect(report).toContain("| ` Steady ` |");
    expect(report).not.toContain("⚠️");
  });

  it("appends a validated run URL at the bottom", () => {
    const runUrl = "https://github.com/streamyfin/streamyfin/actions/runs/123";
    const report = buildReport(
      output({ significant: [entry("LibraryPage", 100, 130)] }),
      { runUrl },
    );
    expect(
      report
        .trimEnd()
        .endsWith(`[Full report in the job summary](<${runUrl}>)`),
    ).toBe(true);
  });

  it("leaves the job summary link out of an empty-scope report", () => {
    const runUrl = "https://github.com/streamyfin/streamyfin/actions/runs/123";
    const report = buildReport(output({}), { runUrl });
    expect(report).toContain("No scenario covers the files this PR changed.");
    expect(report).not.toContain("Full report in the job summary");
  });

  it.each([
    "",
    "http://github.com/streamyfin/streamyfin/actions/runs/123",
    "https://example.com/streamyfin/streamyfin/actions/runs/123",
    "https://github.com/",
    "https://github.com/streamyfin/streamyfin/actions/runs/123 injected",
    "https://github.com/streamyfin/streamyfin/actions/runs/123\ninjected",
    "https://github.com/streamyfin/streamyfin/actions/runs/[123]",
    "https://github.com/streamyfin/streamyfin/actions/runs/(123)",
  ])("rejects an unsafe run URL %s", (runUrl) => {
    expect(() => buildReport(output({}), { runUrl })).toThrow(
      new Error(
        "--run-url must be an https://github.com/ URL without whitespace or brackets",
      ),
    );
  });

  it("drops a duration change smaller than the control drift margin", () => {
    const report = buildReport(
      output({ significant: [entry("LibraryPage", 100, 130)] }),
      {
        control: output({
          significant: [entry("LibraryPage", 100, 120)],
        }),
      },
    );
    expect(report).toContain("✅ No regressions");
    expect(report).not.toContain("| ` LibraryPage ` |");
    expect(report).toContain("1 scenario compared · 1 scenario within noise.");
  });

  it("keeps a duration change at the control drift margin", () => {
    const report = buildReport(
      output({ significant: [entry("LibraryPage", 100, 130)] }),
      {
        control: output({
          significant: [entry("LibraryPage", 100, 100 + 30 / CONTROL_MARGIN)],
        }),
      },
    );
    expect(report).toContain("🔴 1 regression");
    expect(report).toContain(
      "| ` LibraryPage ` | 100.0 | 130.0 | +30.0 | +30% |",
    );
  });

  it("keeps a duration change the control did not measure", () => {
    const report = buildReport(
      output({ significant: [entry("LibraryPage", 100, 130)] }),
      {
        control: output({
          significant: [entry("Unrelated", 100, 120)],
        }),
      },
    );
    expect(report).toContain("🔴 1 regression");
    expect(report).toContain("LibraryPage");
  });

  it("drops a notable change smaller than the control drift margin", () => {
    const report = buildReport(
      output({ significant: [entry("Small", 100, 105)] }),
      {
        control: output({
          significant: [entry("Small", 100, 103)],
        }),
      },
    );
    expect(report).not.toContain("Other notable changes");
    expect(report).toContain("1 scenario compared · 1 scenario within noise.");
  });

  it("uses the empty-scope message when no scenario was compared", () => {
    const report = buildReport(output({}), { headSha: "abcdef1234567" });
    expect(report).toContain("✅ No regressions");
    expect(report).toContain("`abcdef1`");
    expect(report).not.toContain("unknown");
    expect(report).toContain("No scenario covers the files this PR changed.");
    expect(report).not.toContain("0 scenarios compared");
  });

  it("keeps the empty-scope message out of a report with added scenarios", () => {
    const report = buildReport(
      output({
        added: [
          { name: "Brand new", current: { meanDuration: 5, meanCount: 1 } },
        ],
      }),
    );
    expect(report).toContain("Added scenarios");
    expect(report).not.toContain("No scenario covers");
  });

  it("caps the comment below GitHub's limit and says rows were omitted", () => {
    const many = Array.from({ length: MAX_ENTRIES_PER_SECTION }, (_, index) =>
      entry(`Scenario ${index}`, 100, 130, { countDiff: 1 }),
    );
    const report = buildReport(
      output({ significant: many, countChanged: many }),
    );
    expect(report.length).toBeLessThanOrEqual(MAX_COMMENT_LENGTH);
    expect(report).toContain("omitted to stay under the comment size limit");
  });
});

describe("parseReassureOutput", () => {
  it("rejects a non object payload", () => {
    expect(() => parseReassureOutput(null)).toThrow(/root is not an object/);
    expect(() => parseReassureOutput([])).toThrow(/root is not an object/);
  });

  it("rejects a payload whose sections are malformed", () => {
    expect(() =>
      parseReassureOutput({ significant: {}, meaningless: [] }),
    ).toThrow(/significant is not a list/);
  });

  it("rejects an entry with malformed measurements", () => {
    expect(() =>
      parseReassureOutput(
        output({
          significant: [
            {
              ...entry("Broken", 100, 130),
              baseline: { meanDuration: Number.NaN, meanCount: 7 },
            },
          ],
        }),
      ),
    ).toThrow(/baseline\.meanDuration is not a finite number/);
  });

  it("rejects a section that is past the entry limit", () => {
    const significant = [
      ...Array.from({ length: MAX_ENTRIES_PER_SECTION }, (_, index) =>
        entry(`Scenario ${index}`, 100, 100),
      ),
      entry("Late regression", 100, 130),
    ];
    expect(() => buildReport(output({ significant }))).toThrow(
      `significant exceeds the ${MAX_ENTRIES_PER_SECTION}-entry limit`,
    );
  });

  it("rejects a null duration ratio on a non-zero baseline", () => {
    expect(() =>
      parseReassureOutput(
        output({
          meaningless: [
            entry("Broken", 100, 100, { relativeDurationDiff: null }),
          ],
        }),
      ),
    ).toThrow(/meaningless\[0\]\.relativeDurationDiff is not a finite number/);
  });

  it("rejects a commit hash that is not hex of a commit length", () => {
    expect(() =>
      parseReassureOutput(
        output({
          metadata: { current: { commitHash: "not-a-commit-hash" } },
        }),
      ),
    ).toThrow(/commitHash/);
    expect(() =>
      parseReassureOutput(
        output({
          metadata: { current: { commitHash: "a".repeat(41) } },
        }),
      ),
    ).toThrow(/commitHash/);
  });

  it("accepts a valid commit hash and normalizes it to lowercase", () => {
    const parsed = parseReassureOutput(
      output({
        metadata: {
          current: { commitHash: hash("468D3317").toUpperCase() },
        },
      }),
    );
    expect(parsed.metadata?.current?.commitHash).toBe(hash("468d3317"));
  });

  it("sanitizes scenario names before they reach markdown", () => {
    const name =
      "pipe|tick` https://example.com [link](https://example.com) ![img](https://example.com) <details> @mention\nnext\u0007";
    const report = buildReport(
      output({ significant: [entry(name, 100, 130)] }),
    );
    expect(report).toContain(
      "| `` pipe\\|tick` https://example.com [link](https://example.com) ![img](https://example.com) <details> @\u200bmention next `` |",
    );
    expect(report).not.toContain("\nnext");
    expect(report).not.toContain("\u0007");
  });

  it("caps long scenario names", () => {
    const parsed = parseReassureOutput(
      output({ significant: [entry("x".repeat(300), 100, 130)] }),
    );
    const name = parsed.significant[0]?.name ?? "";
    expect([...name]).toHaveLength(MAX_SCENARIO_NAME_LENGTH);
    expect(name.endsWith("…")).toBe(true);
  });

  it("drops fields the comment does not use", () => {
    const parsed = parseReassureOutput({
      ...output({}),
      significant: [
        {
          ...entry("Card", 100, 130),
          current: {
            meanDuration: 130,
            meanCount: 7,
            issues: { initialUpdateCount: 1, redundantUpdates: [2] },
          },
          unexpected: "attacker controlled",
        },
      ],
    });
    expect(parsed.significant[0]).not.toHaveProperty("unexpected");
    expect(parsed.significant[0]?.current).not.toHaveProperty("issues");
  });
});

describe("buildFailureReport", () => {
  const runUrl = "https://github.com/streamyfin/streamyfin/actions/runs/123";

  it("renders the failed run, its commit, and its URL", () => {
    const report = buildFailureReport({
      headSha: hash("ABCDEF12"),
      runUrl,
    });
    expect(report).toContain("### 🐢 Performance: ❌ Run failed");
    expect(report).toContain("Commit `abcdef1`");
    expect(report).toContain(
      "The performance workflow failed before producing a comparison report.",
    );
    expect(report.trimEnd().endsWith(`[View failed run](<${runUrl}>)`)).toBe(
      true,
    );
  });

  it("omits the commit and URL lines when they are not provided", () => {
    const report = buildFailureReport();
    expect(report).not.toContain("Commit `");
    expect(report).not.toContain("View failed run");
  });

  it("validates the commit and URL", () => {
    expect(() => buildFailureReport({ headSha: "not-a-sha" })).toThrow(
      "--head-sha must be a 7 to 40 character hex commit hash",
    );
    expect(() =>
      buildFailureReport({ runUrl: "http://github.com/insecure" }),
    ).toThrow("--run-url must be an https://github.com/ URL");
  });
});

describe("CLI", () => {
  const script = join(__dirname, "reassure-report.ts");
  const runUrl = "https://github.com/streamyfin/streamyfin/actions/runs/123";

  const writeInput = (directory: string) => {
    const input = join(directory, "output.json");
    writeFileSync(
      input,
      JSON.stringify(output({ significant: [entry("LibraryPage", 100, 130)] })),
    );
    return input;
  };

  it("renders the input JSON, creates the output directory, and appends the run URL", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-report-"));
    const input = writeInput(directory);
    const markdown = join(directory, "nested", "comment.md");
    const result = spawnSync(
      "bun",
      [script, input, markdown, "--head-sha", "ABCDEF0", "--run-url", runUrl],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const rendered = readFileSync(markdown, "utf8");
    expect(rendered).toContain("🔴 1 regression");
    expect(rendered).toContain("`unknown` → `abcdef0`");
    expect(
      rendered
        .trimEnd()
        .endsWith(`[Full report in the job summary](<${runUrl}>)`),
    ).toBe(true);
  });

  it("uses .reassure/output.json and .reassure/comment.md by default", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-defaults-"));
    mkdirSync(join(directory, ".reassure"));
    writeFileSync(
      join(directory, ".reassure", "output.json"),
      JSON.stringify(output({ significant: [entry("LibraryPage", 100, 130)] })),
    );
    const result = spawnSync("bun", [script], {
      cwd: directory,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(
      readFileSync(join(directory, ".reassure", "comment.md"), "utf8"),
    ).toContain("LibraryPage");
  });

  it("renders a failure comment without reading an input JSON file", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-failed-"));
    const markdown = join(directory, "comment.md");
    const result = spawnSync(
      "bun",
      [
        script,
        "--failed",
        markdown,
        "--head-sha",
        "ABCDEF0",
        "--run-url",
        runUrl,
      ],
      { cwd: directory, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const rendered = readFileSync(markdown, "utf8");
    expect(rendered).toContain("### 🐢 Performance: ❌ Run failed");
    expect(rendered).toContain("Commit `abcdef0`");
    expect(rendered).toContain(`[View failed run](<${runUrl}>)`);
  });

  it("rejects an invalid head SHA instead of writing a comment", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-bad-sha-"));
    const markdown = join(directory, "comment.md");
    const result = spawnSync(
      "bun",
      [script, "--failed", markdown, "--head-sha", "abc123"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "--head-sha must be a 7 to 40 character hex commit hash",
    );
    expect(existsSync(markdown)).toBe(false);
  });

  it("rejects an invalid run URL instead of writing a comment", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-bad-url-"));
    const input = writeInput(directory);
    const markdown = join(directory, "comment.md");
    const result = spawnSync(
      "bun",
      [script, input, markdown, "--run-url", "http://github.com/insecure"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("https://github.com/");
  });

  it("renders with a control file", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-control-"));
    const input = writeInput(directory);
    const control = join(directory, "control.json");
    writeFileSync(
      control,
      JSON.stringify(output({ significant: [entry("LibraryPage", 100, 120)] })),
    );
    const markdown = join(directory, "comment.md");
    const result = spawnSync(
      "bun",
      [script, input, markdown, "--control", control],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(readFileSync(markdown, "utf8")).toContain("✅ No regressions");
  });

  it("rejects a repeated control argument", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-control-repeat-"));
    const input = writeInput(directory);
    const markdown = join(directory, "comment.md");
    const result = spawnSync(
      "bun",
      [
        script,
        input,
        markdown,
        "--control",
        "one.json",
        "--control",
        "two.json",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage:");
    expect(existsSync(markdown)).toBe(false);
  });

  it("rejects malformed control JSON instead of writing a comment", () => {
    const directory = mkdtempSync(join(tmpdir(), "reassure-control-bad-"));
    const input = writeInput(directory);
    const control = join(directory, "control.json");
    writeFileSync(control, JSON.stringify({ significant: {} }));
    const markdown = join(directory, "comment.md");
    const result = spawnSync(
      "bun",
      [script, input, markdown, "--control", control],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("significant is not a list");
    expect(existsSync(markdown)).toBe(false);
  });
});
