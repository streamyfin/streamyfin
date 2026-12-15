/**
 * Selects the performance scenarios a branch can affect and writes them to
 * `.reassure/scope.txt`: `all` for a global input, an empty file when none
 * match, else one repository-relative scenario path per line.
 *
 * Usage: bun scripts/reassure-scope.ts <baseRef>
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const GLOBAL_INPUTS = [
  "package.json",
  "bun.lock",
  "jest.config.js",
  "jest.perf.config.js",
  "babel.config.js",
  "i18n.ts",
] as const;

/** Whether a changed file can affect every scenario, so scope cannot narrow the run. */
export const isGlobalInput = (file: string) =>
  GLOBAL_INPUTS.includes(file as (typeof GLOBAL_INPUTS)[number]) ||
  file.startsWith("patches/") ||
  file.startsWith("test-utils/") ||
  /^scripts\/reassure-.*\.ts$/.test(file) ||
  /^\.github\/workflows\/perf.*\.yml$/.test(file) ||
  /^tsconfig.*\.json$/.test(file);

/** Keeps scenario paths from `jest --listTests` output and makes them repository-relative. */
export const scenariosFromListTests = (
  listTestsOutput: string,
  cwd = process.cwd(),
) => [
  ...new Set(
    listTestsOutput
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((file) => relative(cwd, file))
      .filter((file) => /\.perf-test\.[jt]sx?$/.test(file)),
  ),
];

/** Reads `.reassure/scope.txt`; undefined means everything, [] means nothing. */
export const readScope = (cwd = process.cwd()): string[] | undefined => {
  const file = join(cwd, ".reassure", "scope.txt");
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  if (text.trim() === "all") return undefined;
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
};

const changedFiles = (baseRef: string) =>
  execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", `${baseRef}...HEAD`],
    {
      encoding: "utf8",
    },
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const relatedScenarios = (files: string[]) => {
  if (files.length === 0) return [];
  const output = execFileSync(
    join("node_modules", ".bin", "jest"),
    [
      "--config",
      "jest.perf.config.js",
      "--testMatch=**/*.perf-test.[jt]s?(x)",
      "--listTests",
      "--findRelatedTests",
      ...files,
    ],
    { encoding: "utf8" },
  );
  return scenariosFromListTests(output);
};

const filesOnHead = () =>
  new Set(
    execFileSync("git", ["ls-tree", "-r", "--name-only", "HEAD"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean),
  );

export const measureScope = (baseRef: string) => {
  const changed = changedFiles(baseRef);
  if (changed.some(isGlobalInput)) return "all" as const;
  const onHead = filesOnHead();
  const deleted = changed.filter((file) => !onHead.has(file));
  if (deleted.some((file) => !/\.perf-test\.[jt]sx?$/.test(file))) {
    return "all" as const;
  }
  return relatedScenarios(changed.filter((file) => onHead.has(file)));
};

if (require.main === module) {
  const baseRef = process.argv[2];
  if (!baseRef || process.argv.length > 3) {
    console.error("Usage: bun scripts/reassure-scope.ts <baseRef>");
    process.exit(1);
  }
  const scope = measureScope(baseRef);
  mkdirSync(".reassure", { recursive: true });
  writeFileSync(
    join(".reassure", "scope.txt"),
    scope === "all"
      ? "all\n"
      : `${scope.join("\n")}${scope.length ? "\n" : ""}`,
  );
  console.log(
    scope === "all"
      ? "Performance scope: all scenarios."
      : `Performance scope: ${scope.length} scenario${scope.length === 1 ? "" : "s"}.`,
  );
}
