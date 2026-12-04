import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// CLAUDE.md is loaded into an assistant's context on every session, so a stale
// line there is worse than no line: it is a confident wrong answer. These tests
// pin the two lists that drift the fastest, in both directions, so adding or
// removing a module or a tab group fails here until the file is updated.

const root = __dirname;
const claudeMd = readFileSync(join(root, "CLAUDE.md"), "utf8");

const directories = (path: string) =>
  readdirSync(join(root, path), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

/**
 * Backticked names in the sentence that starts with `heading`, keeping only the
 * tokens that look like the thing being listed. The sentence ends at the next
 * bullet or blank line, so a neighbouring rule cannot leak into the list.
 */
const documentedNames = (heading: string, shape: RegExp) => {
  const sentence = claudeMd.split(heading)[1]?.split(/\n\s*\n|\n- /)[0] ?? "";
  return [...sentence.matchAll(/`([^`]+)`/g)]
    .map((match) => match[1])
    .filter((name) => shape.test(name));
};

const MODULE_NAME = /^[a-z][a-z-]*$/;
const TAB_GROUP = /^\([a-z-]+\)$/;

const missing = (expected: string[], present: string[]) =>
  expected.filter((name) => !present.includes(name));

const exists = (path: string, base = root) => existsSync(join(base, path));

const backtickedTokens = (text: string) =>
  [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

const readParagraphs = (text: string) =>
  text.split(/\n[ \t]*\n/).filter((block) => block.startsWith("Read:"));

const learnedFacts =
  claudeMd.split("## Learned facts")[1]?.split("\n## ")[0] ?? "";

describe("CLAUDE.md stays true", () => {
  const modules = directories("modules");
  const documentedModules = documentedNames("**Native modules**", MODULE_NAME);

  test("every native module is documented", () => {
    // A non-empty list here names the modules to add to the "Native modules"
    // paragraph of CLAUDE.md.
    expect(missing(modules, documentedModules)).toEqual([]);
  });

  test("no documented native module has been removed", () => {
    // A non-empty list here names modules CLAUDE.md still advertises but that
    // no longer exist under modules/.
    expect(missing(documentedModules, modules)).toEqual([]);
  });

  // The combined groups hold routes shared by several tabs; they are described
  // in their own sentence rather than listed as tabs.
  const tabs = directories("app/(auth)/(tabs)").filter(
    (name) => name.startsWith("(") && !name.includes(","),
  );
  const documentedTabs = documentedNames("Tab groups:", TAB_GROUP);

  test("every tab group is documented", () => {
    expect(missing(tabs, documentedTabs)).toEqual([]);
  });

  test("no documented tab group has been removed", () => {
    expect(missing(documentedTabs, tabs)).toEqual([]);
  });

  test("every convention document is indexed", () => {
    // The reverse of the link check: a new docs/conventions/ file that nobody
    // added a row for would otherwise stay invisible to whoever reads CLAUDE.md.
    // Scoped to the Conventions table on purpose: a passing mention elsewhere in
    // the file is not an index entry.
    const table = claudeMd.split("## Conventions")[1]?.split("\n## ")[0] ?? "";
    const indexed = [
      ...table.matchAll(/\]\((docs\/conventions\/[^)]+\.md)\)/g),
    ].map((match) => match[1]);
    const documents = readdirSync(join(root, "docs/conventions"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/conventions/${name}`);
    expect(documents.filter((path) => !indexed.includes(path))).toEqual([]);
  });

  // A file with no index line is never found.
  const indexedFacts = [...learnedFacts.matchAll(/^- `([a-z0-9-]+)`/gm)].map(
    (match) => match[1],
  );
  const factFiles = readdirSync(join(root, ".claude/learned-facts"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -".md".length));

  test("every learned fact is indexed", () => {
    expect(missing(factFiles, indexedFacts)).toEqual([]);
  });

  test("every convention document referenced exists", () => {
    const links = [...claudeMd.matchAll(/\]\((docs\/[^)]+\.md)\)/g)].map(
      (match) => match[1],
    );
    const broken = links.filter((path) => {
      try {
        readFileSync(join(root, path), "utf8");
        return false;
      } catch {
        return true;
      }
    });
    expect(broken).toEqual([]);
  });
});

describe("the review-pr skill stays true", () => {
  // Assistants read this skill on every review; a stale reference sends them to
  // a file that is gone.
  const skillDir = join(root, ".claude/skills/review-pr");
  const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const lensesMd = readFileSync(join(skillDir, "references/lenses.md"), "utf8");

  test("every path and learned fact a lens reads exists", () => {
    const lenses = lensesMd.match(/^## /gm) ?? [];
    const paragraphs = readParagraphs(lensesMd);
    expect(lenses.length).toBeGreaterThan(0);
    expect(paragraphs.length).toBe(lenses.length);
    const tokens = paragraphs.flatMap(backtickedTokens);
    expect(tokens.length).toBeGreaterThan(0);
    const broken = tokens.filter((token) =>
      token.includes("/") || token.includes(".")
        ? !exists(token)
        : !exists(`.claude/learned-facts/${token}.md`),
    );
    expect(broken).toEqual([]);
  });

  test("every learned-facts section a lens names is in CLAUDE.md", () => {
    const sections = lensesMd
      .split("\n")
      .filter((line) => line.startsWith("Sections:"))
      .flatMap((line) =>
        line
          .slice("Sections:".length)
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name.length > 0),
      );
    expect(sections.length).toBeGreaterThan(0);
    const present = learnedFacts
      .split("\n")
      .filter((line) => line.endsWith(":"))
      .map((line) => line.slice(0, -1));
    expect(present.length).toBeGreaterThan(0);
    expect(missing(sections, present)).toEqual([]);
  });

  test("every repo path SKILL.md names exists", () => {
    const prose = skillMd.replace(/```[\s\S]*?```/g, "");
    const repoFile = /\.(md|ts|tsx|js|jsx|json|lock|ya?ml|patch|txt)$/;
    const prefixes = [
      "docs/",
      "scripts/",
      ".github/",
      ".claude/",
      "translations/",
      "references/",
      "patches/",
    ];
    const paths = backtickedTokens(prose)
      .filter(
        (token) =>
          !token.includes("<") &&
          !token.includes("*") &&
          !token.includes(" ") &&
          !token.includes("://"),
      )
      .filter(
        (token) =>
          token.endsWith("/") ||
          repoFile.test(token) ||
          prefixes.some((prefix) => token.startsWith(prefix)),
      )
      .map((token) => token.replace(/\/$/, ""));
    expect(paths.length).toBeGreaterThan(0);
    const broken = paths.filter((path) =>
      path.startsWith("references/") ? !exists(path, skillDir) : !exists(path),
    );
    expect(broken).toEqual([]);
  });

  test("every script SKILL.md runs exists", () => {
    const scriptNames = [...skillMd.matchAll(/bun run ([\w:-]+)/g)].map(
      (match) => match[1],
    );
    expect(scriptNames.length).toBeGreaterThan(0);
    const packageJson = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(missing(scriptNames, Object.keys(packageJson.scripts))).toEqual([]);

    const scriptPaths = [...skillMd.matchAll(/bun (scripts\/[\w./-]+)/g)].map(
      (match) => match[1],
    );
    expect(scriptPaths.length).toBeGreaterThan(0);
    expect(scriptPaths.filter((path) => !exists(path))).toEqual([]);
  });

  test("AGENTS.md links resolve", () => {
    const agentsMd = readFileSync(join(root, "AGENTS.md"), "utf8");
    const links = [...agentsMd.matchAll(/\]\(([^)]+)\)/g)].map(
      (match) => match[1],
    );
    expect(links.length).toBeGreaterThan(0);
    expect(links.filter((path) => !exists(path))).toEqual([]);
  });
});
