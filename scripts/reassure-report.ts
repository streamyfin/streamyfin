/**
 * Turns Reassure's `.reassure/output.json` into the PR comment.
 *
 * Reassure flags a duration change at 5% with no absolute floor, and puts a
 * 🔴 on every scenario with an initial or redundant update. On a shared CI
 * runner that is mostly noise: a 0.2 ms wobble on a 2 ms scenario reads as a
 * regression. Its thresholds are not configurable, so the comment is built
 * here from the JSON instead, and the full report stays in the job summary.
 *
 * A 🔴 here means a duration regression past both floors, or a render count
 * that went up. The JSON comes from an artifact a fork pull request can
 * control, so it is validated and copied into a whitelisted shape before any
 * of it reaches markdown.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A change under this many milliseconds is timer noise, whatever its percentage. */
export const MIN_DURATION_DIFF_MS = 1;
/** A change under this share of the baseline is within run to run variance. */
export const MIN_RELATIVE_DURATION_DIFF = 0.1;
/** A change this many milliseconds long can matter at a lower relative difference. */
export const MIN_LARGE_DURATION_DIFF_MS = 8;
/** The lower relative floor a large absolute change has to pass. */
export const MIN_LARGE_RELATIVE_DURATION_DIFF = 0.05;
/** An unconfirmed change under this many milliseconds is not worth folding into the report. */
export const MIN_NOTABLE_UNCONFIRMED_DIFF_MS = 10;
/** The folded notable-changes table never grows past this many rows. */
export const MAX_NOTABLE_ROWS = 15;
/**
 * Run-to-run coefficient of variation (standard deviation divided by mean)
 * above which a duration row is too noisy to read as a clean result.
 */
export const HIGH_VARIANCE_CV = 0.15;
/** GitHub rejects comments at 65,536 characters; this leaves a small margin. */
export const MAX_COMMENT_LENGTH = 65_000;
/** A longer scenario name crowds its whole row out of the comment. */
export const MAX_SCENARIO_NAME_LENGTH = 120;
/** A section longer than this is rejected outright; silently trimming it could hide real rows. */
export const MAX_ENTRIES_PER_SECTION = 1000;
/** Actions workflow URLs are short; a longer one only fills the comment. */
export const MAX_RUN_URL_LENGTH = 500;
/** A duration change must be at least this many times the base-versus-base drift. */
export const CONTROL_MARGIN = 2;

export interface Run {
  meanDuration: number;
  meanCount: number;
  stdevDuration?: number;
}

export interface EntryStability {
  current?: number;
  baseline?: number;
}

export interface ComparedEntry {
  name: string;
  baseline: Run;
  current: Run;
  stability?: EntryStability;
  durationDiff: number;
  relativeDurationDiff: number | null;
  isDurationDiffSignificant: boolean;
  countDiff: number;
}

export interface AddedEntry {
  name: string;
  current: Run;
  stability?: EntryStability;
}

export interface RemovedEntry {
  name: string;
  baseline: Run;
  stability?: EntryStability;
}

export interface ReassureOutput {
  metadata?: {
    current?: { branch?: string; commitHash?: string };
    baseline?: { branch?: string; commitHash?: string };
  };
  significant: ComparedEntry[];
  meaningless: ComparedEntry[];
  countChanged: ComparedEntry[];
  added: AddedEntry[];
  removed: RemovedEntry[];
}

interface TableSection {
  title: string;
  header: string[];
  rows: string[];
}

export interface ReportOptions {
  headSha?: string;
  runUrl?: string;
  control?: unknown;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (where: string, what: string): never => {
  throw new Error(`output.json: ${where} ${what}`);
};

const finiteNumber = (value: unknown, where: string) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(where, "is not a finite number");
  }
  return value;
};

const nonNegativeNumber = (value: unknown, where: string) => {
  const number = finiteNumber(value, where);
  if (number < 0) return fail(where, "is negative");
  return number;
};

const capScenarioName = (name: string) => {
  const characters: string[] = [];
  const iterator = name[Symbol.iterator]();
  for (let index = 0; index <= MAX_SCENARIO_NAME_LENGTH; index += 1) {
    const next = iterator.next();
    if (next.done) break;
    characters.push(next.value);
  }
  return characters.length > MAX_SCENARIO_NAME_LENGTH
    ? `${characters.slice(0, MAX_SCENARIO_NAME_LENGTH - 1).join("")}…`
    : characters.join("");
};

const sanitizeScenarioName = (name: string) => {
  const flattened = name
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  return capScenarioName(flattened.replaceAll("@", "@\u200b"));
};

const parseName = (value: unknown, where: string) => {
  if (typeof value !== "string") return fail(where, "is not text");
  const name = sanitizeScenarioName(value);
  if (name === "") return fail(where, "has no usable scenario name");
  return name;
};

const parseRun = (value: unknown, where: string): Run => {
  if (!isPlainObject(value)) return fail(where, "is not a measurement");
  const run: Run = {
    meanDuration: nonNegativeNumber(
      value.meanDuration,
      `${where}.meanDuration`,
    ),
    meanCount: nonNegativeNumber(value.meanCount, `${where}.meanCount`),
  };
  if (value.stdevDuration !== undefined) {
    run.stdevDuration = nonNegativeNumber(
      value.stdevDuration,
      `${where}.stdevDuration`,
    );
  }
  return run;
};

const optionalNonNegativeNumber = (value: unknown, where: string) =>
  value === undefined ? undefined : nonNegativeNumber(value, where);

const parseStability = (
  value: unknown,
  where: string,
): EntryStability | undefined => {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return fail(where, "is not a stability object");
  const current = optionalNonNegativeNumber(value.current, `${where}.current`);
  const baseline = optionalNonNegativeNumber(
    value.baseline,
    `${where}.baseline`,
  );
  return {
    ...(current === undefined ? {} : { current }),
    ...(baseline === undefined ? {} : { baseline }),
  };
};

const parseComparedEntry = (value: unknown, where: string): ComparedEntry => {
  if (!isPlainObject(value)) return fail(where, "is not a compared entry");
  if (typeof value.isDurationDiffSignificant !== "boolean") {
    return fail(where, "has no boolean isDurationDiffSignificant");
  }
  const stability = parseStability(value.stability, `${where}.stability`);
  const baseline = parseRun(value.baseline, `${where}.baseline`);
  return {
    name: parseName(value.name, `${where}.name`),
    baseline,
    current: parseRun(value.current, `${where}.current`),
    ...(stability ? { stability } : {}),
    durationDiff: finiteNumber(value.durationDiff, `${where}.durationDiff`),
    relativeDurationDiff:
      baseline.meanDuration === 0 && value.relativeDurationDiff === null
        ? null
        : finiteNumber(
            value.relativeDurationDiff,
            `${where}.relativeDurationDiff`,
          ),
    isDurationDiffSignificant: value.isDurationDiffSignificant,
    countDiff: finiteNumber(value.countDiff, `${where}.countDiff`),
  };
};

const parseAddedEntry = (value: unknown, where: string): AddedEntry => {
  if (!isPlainObject(value)) return fail(where, "is not an added entry");
  const stability = parseStability(value.stability, `${where}.stability`);
  return {
    name: parseName(value.name, `${where}.name`),
    current: parseRun(value.current, `${where}.current`),
    ...(stability ? { stability } : {}),
  };
};

const parseRemovedEntry = (value: unknown, where: string): RemovedEntry => {
  if (!isPlainObject(value)) return fail(where, "is not a removed entry");
  const stability = parseStability(value.stability, `${where}.stability`);
  return {
    name: parseName(value.name, `${where}.name`),
    baseline: parseRun(value.baseline, `${where}.baseline`),
    ...(stability ? { stability } : {}),
  };
};

const parseEntries = <T>(
  value: unknown,
  key: string,
  parseEntry: (value: unknown, where: string) => T,
) => {
  if (!Array.isArray(value)) return fail(key, "is not a list");
  if (value.length > MAX_ENTRIES_PER_SECTION) {
    return fail(key, `exceeds the ${MAX_ENTRIES_PER_SECTION}-entry limit`);
  }
  return value.map((entry, index) => parseEntry(entry, `${key}[${index}]`));
};

const COMMIT_HASH = /^[0-9a-f]{7,40}$/i;

const parseCommitHash = (value: unknown, where: string) => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !COMMIT_HASH.test(value)) {
    return fail(where, "is not a 7 to 40 character hex commit hash");
  }
  return value.toLowerCase();
};

const parseMetadataRun = (value: unknown, where: string) => {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) return fail(where, "is not metadata");
  if (value.branch !== undefined && typeof value.branch !== "string") {
    return fail(`${where}.branch`, "is not text");
  }
  const commitHash = parseCommitHash(value.commitHash, `${where}.commitHash`);
  return commitHash ? { commitHash } : undefined;
};

/**
 * Copies untrusted Reassure comparison JSON into the fields the comment uses,
 * or throws when it does not have the shape Reassure 1.6.1 writes. Scenario
 * names are flattened, capped and mention-defused here; `cell` renders each
 * one as a code span at the table boundary.
 */
export const parseReassureOutput = (value: unknown): ReassureOutput => {
  if (!isPlainObject(value)) return fail("root", "is not an object");
  if (value.metadata !== undefined && !isPlainObject(value.metadata)) {
    return fail("metadata", "is not an object");
  }
  const baselineMetadata = isPlainObject(value.metadata)
    ? parseMetadataRun(value.metadata.baseline, "metadata.baseline")
    : undefined;
  const currentMetadata = isPlainObject(value.metadata)
    ? parseMetadataRun(value.metadata.current, "metadata.current")
    : undefined;
  const metadata =
    baselineMetadata || currentMetadata
      ? {
          ...(baselineMetadata ? { baseline: baselineMetadata } : {}),
          ...(currentMetadata ? { current: currentMetadata } : {}),
        }
      : undefined;

  return {
    ...(metadata ? { metadata } : {}),
    significant: parseEntries(
      value.significant,
      "significant",
      parseComparedEntry,
    ),
    meaningless: parseEntries(
      value.meaningless,
      "meaningless",
      parseComparedEntry,
    ),
    countChanged: parseEntries(
      value.countChanged,
      "countChanged",
      parseComparedEntry,
    ),
    added: parseEntries(value.added, "added", parseAddedEntry),
    removed: parseEntries(value.removed, "removed", parseRemovedEntry),
  };
};

type DurationChange = ComparedEntry & { relativeDurationDiff: number };
type ControlDiffs = Map<string, number>;

const controlDiffs = (untrustedControl: unknown): ControlDiffs => {
  const control = parseReassureOutput(untrustedControl);
  const diffs: ControlDiffs = new Map();
  for (const entry of [...control.significant, ...control.meaningless]) {
    diffs.set(entry.name, Math.abs(entry.durationDiff));
  }
  return diffs;
};

const passesControl = (entry: ComparedEntry, control?: ControlDiffs) => {
  const controlDiff = control?.get(entry.name);
  return (
    controlDiff === undefined ||
    Math.abs(entry.durationDiff) >= CONTROL_MARGIN * controlDiff
  );
};

const isRealDurationChange = (
  entry: ComparedEntry,
  control?: ControlDiffs,
): entry is DurationChange =>
  entry.relativeDurationDiff !== null &&
  entry.isDurationDiffSignificant &&
  passesControl(entry, control) &&
  ((Math.abs(entry.durationDiff) >= MIN_DURATION_DIFF_MS &&
    Math.abs(entry.relativeDurationDiff) >= MIN_RELATIVE_DURATION_DIFF) ||
    (Math.abs(entry.durationDiff) >= MIN_LARGE_DURATION_DIFF_MS &&
      Math.abs(entry.relativeDurationDiff) >=
        MIN_LARGE_RELATIVE_DURATION_DIFF));

const hasRelativeDuration = (entry: ComparedEntry): entry is DurationChange =>
  entry.relativeDurationDiff !== null;

const fixed = (value: number) => value.toFixed(1);
const signed = (value: string, raw: number) => `${raw > 0 ? "+" : ""}${value}`;
const percent = (ratio: number) => signed(`${Math.round(ratio * 100)}%`, ratio);

const cell = (name: string) => {
  const text = sanitizeScenarioName(name).replaceAll("|", "\\|");
  const longestRun = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longestRun + 1);
  return `${fence} ${text} ${fence}`;
};

const byRelativeChange = (a: DurationChange, b: DurationChange) =>
  Math.abs(b.relativeDurationDiff) - Math.abs(a.relativeDurationDiff);
const byCountChange = (a: ComparedEntry, b: ComparedEntry) =>
  Math.abs(b.countDiff) - Math.abs(a.countDiff);

const DURATION_HEADER = [
  "| Scenario | Before (ms) | After (ms) | Δ (ms) | Δ % |",
  "| --- | ---: | ---: | ---: | ---: |",
];
const COUNT_HEADER = [
  "| Scenario | Before | After | Δ |",
  "| --- | ---: | ---: | ---: |",
];
const SINGLE_HEADER = ["| Scenario | Duration (ms) |", "| --- | ---: |"];

const spreadFromRun = (run?: Run) => {
  if (
    !run ||
    run.meanDuration <= 0 ||
    run.stdevDuration === undefined ||
    run.stdevDuration <= 0
  ) {
    return undefined;
  }
  return run.stdevDuration / run.meanDuration;
};

const usableSpread = (value?: number) =>
  value !== undefined && Number.isFinite(value) && value >= 0
    ? value
    : undefined;

const spreadFrom = (stabilityValue: number | undefined, run?: Run) =>
  usableSpread(stabilityValue) ?? spreadFromRun(run);

interface TimedEntry {
  stability?: EntryStability;
  baseline?: Run;
  current?: Run;
}

const isHighVariance = (entry: TimedEntry) =>
  [
    spreadFrom(entry.stability?.baseline, entry.baseline),
    spreadFrom(entry.stability?.current, entry.current),
  ].some((spread) => spread !== undefined && spread > HIGH_VARIANCE_CV);

const durationRow = (entry: DurationChange) =>
  `| ${cell(entry.name)}${isHighVariance(entry) ? " ⚠️" : ""}${
    entry.countDiff !== 0
      ? ` (${signed(String(entry.countDiff), entry.countDiff)} renders)`
      : ""
  } | ${fixed(entry.baseline.meanDuration)} | ${fixed(
    entry.current.meanDuration,
  )} | ${signed(
    fixed(entry.durationDiff),
    entry.durationDiff,
  )} | ${percent(entry.relativeDurationDiff)} |`;

const countRow = (entry: ComparedEntry) =>
  `| ${cell(entry.name)} | ${entry.baseline.meanCount} | ${
    entry.current.meanCount
  } | ${signed(String(entry.countDiff), entry.countDiff)} |`;

const renderSection = (
  { title, header, rows }: TableSection,
  rowCap: number,
) => {
  const shown = rows.slice(0, rowCap);
  if (shown.length === 0) return [];
  const omitted = rows.length - shown.length;
  return [
    `#### ${title}`,
    "",
    ...header,
    ...shown,
    ...(omitted > 0
      ? [
          `_… ${plural(
            omitted,
            "row",
          )} omitted to stay under the comment size limit._`,
        ]
      : []),
    "",
  ];
};

const sha = (run?: { commitHash?: string }) =>
  `\`${run?.commitHash?.slice(0, 7) ?? "unknown"}\``;

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const RUN_URL_PREFIX = "https://github.com/";
const RUN_URL_FORBIDDEN = /[\s<>[\]{}()]/u;

const validateHeadSha = (headSha: string) => {
  if (!COMMIT_HASH.test(headSha)) {
    throw new Error("--head-sha must be a 7 to 40 character hex commit hash");
  }
  return headSha.toLowerCase();
};

const validateRunUrl = (runUrl: string) => {
  if (
    runUrl.length > MAX_RUN_URL_LENGTH ||
    runUrl.length <= RUN_URL_PREFIX.length ||
    !runUrl.startsWith(RUN_URL_PREFIX) ||
    RUN_URL_FORBIDDEN.test(runUrl)
  ) {
    throw new Error(
      "--run-url must be an https://github.com/ URL without whitespace or brackets",
    );
  }
  try {
    const url = new URL(runUrl);
    if (url.protocol !== "https:" || url.hostname !== "github.com") {
      throw new Error("wrong host");
    }
  } catch {
    throw new Error(
      "--run-url must be an https://github.com/ URL without whitespace or brackets",
    );
  }
  return runUrl;
};

const validateOptions = (options: ReportOptions) => ({
  headSha:
    options.headSha === undefined
      ? undefined
      : validateHeadSha(options.headSha),
  runUrl:
    options.runUrl === undefined ? undefined : validateRunUrl(options.runUrl),
});

export const buildReport = (
  untrustedOutput: unknown,
  options: ReportOptions = {},
): string => {
  const output = parseReassureOutput(untrustedOutput);
  const { headSha, runUrl } = validateOptions(options);
  const control =
    options.control === undefined ? undefined : controlDiffs(options.control);

  const real = output.significant.filter((entry) =>
    isRealDurationChange(entry, control),
  );
  const regressions = real
    .filter((entry) => entry.durationDiff > 0)
    .sort(byRelativeChange);
  const improvements = real
    .filter((entry) => entry.durationDiff < 0)
    .sort(byRelativeChange);
  const countUp = output.countChanged
    .filter((entry) => entry.countDiff > 0)
    .sort(byCountChange);
  const countDown = output.countChanged
    .filter((entry) => entry.countDiff < 0)
    .sort(byCountChange);
  const notable = [
    ...output.significant.filter(
      (entry) =>
        !isRealDurationChange(entry, control) &&
        passesControl(entry, control) &&
        Math.abs(entry.durationDiff) >= MIN_DURATION_DIFF_MS,
    ),
    ...output.meaningless.filter(
      (entry) =>
        passesControl(entry, control) &&
        Math.abs(entry.durationDiff) >= MIN_NOTABLE_UNCONFIRMED_DIFF_MS,
    ),
  ]
    .filter(hasRelativeDuration)
    .sort((a, b) => Math.abs(b.durationDiff) - Math.abs(a.durationDiff));

  const findings = regressions.length + countUp.length;
  const credits = improvements.length + countDown.length;
  const verdict = [
    findings ? `🔴 ${plural(findings, "regression")}` : "✅ No regressions",
    ...(credits ? [`🟢 ${plural(credits, "improvement")}`] : []),
  ].join(" · ");

  const sections: TableSection[] = [
    {
      title: "Duration regressions",
      header: DURATION_HEADER,
      rows: regressions.map(durationRow),
    },
    {
      title: "More renders",
      header: COUNT_HEADER,
      rows: countUp.map(countRow),
    },
    {
      title: "Duration improvements",
      header: DURATION_HEADER,
      rows: improvements.map(durationRow),
    },
    {
      title: "Fewer renders",
      header: COUNT_HEADER,
      rows: countDown.map(countRow),
    },
    {
      title: "Added scenarios",
      header: SINGLE_HEADER,
      rows: output.added.map(
        (entry) =>
          `| ${cell(entry.name)}${isHighVariance(entry) ? " ⚠️" : ""} | ${fixed(
            entry.current.meanDuration,
          )} |`,
      ),
    },
    {
      title: "Removed scenarios",
      header: SINGLE_HEADER,
      rows: output.removed.map(
        (entry) =>
          `| ${cell(entry.name)}${isHighVariance(entry) ? " ⚠️" : ""} | ${fixed(
            entry.baseline.meanDuration,
          )} |`,
      ),
    },
  ];
  const highVarianceRows = [
    ...regressions,
    ...improvements,
    ...notable,
    ...output.added,
    ...output.removed,
  ].some(isHighVariance);
  const totalCompared = output.significant.length + output.meaningless.length;
  const quiet = Math.max(0, totalCompared - real.length - notable.length);
  const nothingCompared =
    totalCompared === 0 && output.added.length + output.removed.length === 0;
  const summaryLine = nothingCompared
    ? "No scenario covers the files this PR changed."
    : `${plural(totalCompared, "scenario")} compared · ${plural(
        quiet,
        "scenario",
      )} within noise.`;
  const targetCommit =
    headSha === undefined ? output.metadata?.current : { commitHash: headSha };
  const mergeSuffix =
    headSha !== undefined &&
    output.metadata?.current?.commitHash &&
    output.metadata.current.commitHash !== headSha
      ? ` (merge ${sha(output.metadata.current)})`
      : "";
  const comparison = `${
    nothingCompared && !output.metadata?.baseline
      ? ""
      : `${sha(output.metadata?.baseline)} → `
  }${sha(targetCommit)}${mergeSuffix}`;

  const notableRows = notable.slice(0, MAX_NOTABLE_ROWS).map(durationRow);
  const renderNotable = (rowCap: number) => {
    const rows = notableRows.slice(0, rowCap);
    if (rows.length === 0) return [];
    return [
      "<details>",
      `<summary>Other notable changes (${plural(notable.length, "scenario")})</summary>`,
      "",
      ...DURATION_HEADER,
      ...rows,
      "",
      "</details>",
      "",
    ];
  };

  const partsFor = (rowCap: number) => [
    `### 🐢 Performance: ${verdict}`,
    "",
    comparison,
    "",
    ...sections.flatMap((section) => renderSection(section, rowCap)),
    ...renderNotable(rowCap),
    ...(highVarianceRows
      ? [
          `_⚠️ marks a scenario whose run-to-run duration spread exceeded ${
            HIGH_VARIANCE_CV * 100
          }% of its mean duration._`,
          "",
        ]
      : []),
    summaryLine,
    "",
    // An empty scope writes no comparison, so the job summary has no report.
    ...(runUrl && !nothingCompared
      ? [`[Full report in the job summary](<${runUrl}>)`, ""]
      : []),
  ];
  const lengthOf = (parts: string[]) =>
    parts.reduce((length, part) => length + part.length, 0) + parts.length - 1;

  // Every section is sorted by importance, so one shared cap keeps the most
  // useful rows of each kind. Omitting the last row of a section also removes
  // its omission note, so the length is not monotonic in the cap: scan down
  // from the largest cap instead of binary searching, and join the first fit.
  const mostRows = sections.reduce(
    (most, section) => Math.max(most, section.rows.length),
    notableRows.length,
  );
  for (let candidate = mostRows; candidate >= 1; candidate -= 1) {
    const parts = partsFor(candidate);
    if (lengthOf(parts) <= MAX_COMMENT_LENGTH) return parts.join("\n");
  }
  return partsFor(0).join("\n");
};

export const buildFailureReport = (options: ReportOptions = {}): string => {
  const { headSha, runUrl } = validateOptions(options);
  return [
    "### 🐢 Performance: ❌ Run failed",
    "",
    ...(headSha === undefined
      ? []
      : [`Commit ${sha({ commitHash: headSha })}`, ""]),
    "The performance workflow failed before producing a comparison report.",
    "",
    ...(runUrl === undefined ? [] : [`[View failed run](<${runUrl}>)`, ""]),
  ].join("\n");
};

interface CliArguments {
  input: string;
  output: string;
  failed: boolean;
  headSha?: string;
  runUrl?: string;
  control?: string;
}

const usage =
  "Usage: bun scripts/reassure-report.ts [input-json] [output-md] [--head-sha <sha>] [--run-url <url>] [--control <path>]\n       bun scripts/reassure-report.ts --failed [output-md] [--head-sha <sha>] [--run-url <url>]";

const parseCliArguments = (args: string[]): CliArguments => {
  const positional: string[] = [];
  let failed = false;
  let headSha: string | undefined;
  let runUrl: string | undefined;
  let control: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--failed") {
      if (failed) throw new Error(usage);
      failed = true;
    } else if (
      argument === "--head-sha" ||
      argument === "--run-url" ||
      argument === "--control"
    ) {
      if (index + 1 >= args.length) throw new Error(usage);
      if (argument === "--head-sha") {
        if (headSha !== undefined) throw new Error(usage);
        headSha = args[index + 1];
      } else if (argument === "--run-url") {
        if (runUrl !== undefined) throw new Error(usage);
        runUrl = args[index + 1];
      } else {
        if (control !== undefined) throw new Error(usage);
        control = args[index + 1];
      }
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new Error(usage);
    } else {
      positional.push(argument);
    }
  }
  if (positional.length > (failed ? 1 : 2)) throw new Error(usage);
  return {
    input: positional[0] ?? ".reassure/output.json",
    output: failed
      ? (positional[0] ?? ".reassure/comment.md")
      : (positional[1] ?? ".reassure/comment.md"),
    failed,
    headSha,
    runUrl,
    control,
  };
};

if (require.main === module) {
  try {
    const { input, output, failed, headSha, runUrl, control } =
      parseCliArguments(process.argv.slice(2));
    const options = { headSha, runUrl };
    const report = failed
      ? buildFailureReport(options)
      : buildReport(JSON.parse(readFileSync(input, "utf8")), {
          ...options,
          ...(control === undefined
            ? {}
            : { control: JSON.parse(readFileSync(control, "utf8")) }),
        });
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, report);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
