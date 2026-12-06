import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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

/**
 * The paragraphs that start with `label`: from the `Label:` line to the next
 * blank line, so multi-line trigger lists read as one block.
 */
const labeledBlocks = (text: string, label: string) =>
  text
    .split(/\n[ \t]*\n/)
    .filter((block) => block.startsWith(`${label}:`))
    .flatMap((block) => backtickedTokens(block));

const learnedFacts =
  claudeMd.split("## Learned facts")[1]?.split("\n## ")[0] ?? "";

const REPO_FILE =
  /\.(md|ts|tsx|js|jsx|mjs|json|lock|ya?ml|patch|txt|grit|sh|swift|kt)$/;
const SKILL_PATH_PREFIXES = [
  "docs/",
  "scripts/",
  ".github/",
  ".claude/",
  "translations/",
  "references/",
  "patches/",
  "modules/",
  "providers/",
  "utils/",
  "components/",
  "hooks/",
  "constants/",
  "targets/",
  "plugins/",
  "services/",
  "app/",
];

const withoutFences = (text: string) => text.replace(/```[\s\S]*?```/g, "");

const githubSlug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");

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

  // A file with no index line is never found, and an index line with no file
  // sends the reader to a fact that is gone.
  const indexedFacts = [...learnedFacts.matchAll(/^- `([a-z0-9-]+)`/gm)].map(
    (match) => match[1],
  );
  const factFiles = readdirSync(join(root, ".claude/learned-facts"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -".md".length));

  test("every learned fact is indexed", () => {
    expect(missing(factFiles, indexedFacts)).toEqual([]);
  });

  test("no indexed learned fact is missing its file", () => {
    expect(missing(indexedFacts, factFiles)).toEqual([]);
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
        ? !exists(token.replace(/\/$/, ""))
        : !exists(`.claude/learned-facts/${token}.md`),
    );
    expect(broken).toEqual([]);
  });

  test("every literal path in a lens trigger exists", () => {
    const paths = labeledBlocks(lensesMd, "Fires on")
      .filter(
        (token) =>
          !token.includes("*") && !token.includes("<") && !token.includes(" "),
      )
      .filter((token) => token.includes("/") || REPO_FILE.test(token))
      .map((token) => token.replace(/\/$/, ""));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => !exists(path))).toEqual([]);
  });

  test("every learned-facts section a lens names is in CLAUDE.md", () => {
    const lensBlocks = lensesMd
      .split(/\n(?=## )/)
      .filter((block) => block.startsWith("## "));
    const sections: string[] = [];
    for (const block of lensBlocks) {
      const name = block.split("\n", 1)[0].replace(/^## /, "").trim();
      if (name === "Baseline") continue;
      const line = block
        .split("\n")
        .find((blockLine) => blockLine.startsWith("Sections:"));
      // Every non-Baseline lens names the learned-facts sections it scans.
      expect(line).toBeDefined();
      sections.push(
        ...(line ?? "")
          .slice("Sections:".length)
          .split(",")
          .map((section) => section.trim())
          .filter((section) => section.length > 0),
      );
    }
    expect(sections.length).toBeGreaterThan(0);
    const present = learnedFacts
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[A-Z][A-Za-z0-9 &/-]+:$/.test(line))
      .map((line) => line.slice(0, -1));
    expect(present.length).toBeGreaterThan(0);
    expect(missing(sections, present)).toEqual([]);
    expect(missing(present, sections)).toEqual([]);
  });

  test("every repo path SKILL.md names exists", () => {
    const prose = withoutFences(skillMd);
    const paths = backtickedTokens(prose)
      .map((token) => token.split("#")[0].replace(/\/$/, ""))
      .filter((token) => token.length > 0)
      .filter(
        (token) =>
          !token.includes("<") &&
          !token.includes("*") &&
          !token.includes(" ") &&
          !token.includes("://"),
      )
      .filter(
        (token) =>
          REPO_FILE.test(token) ||
          SKILL_PATH_PREFIXES.some((prefix) => token.startsWith(prefix)),
      );
    expect(paths.length).toBeGreaterThan(0);
    const broken = paths.filter((path) =>
      path.startsWith("references/") ? !exists(path, skillDir) : !exists(path),
    );
    expect(broken).toEqual([]);
  });

  test("every script SKILL.md runs exists", () => {
    // Only the runnable block inside ## Checks counts: prose warnings about
    // legs that rewrite files must not match.
    const checks = skillMd.split("## Checks")[1]?.split("\n## ")[0] ?? "";
    const bashBlocks = [...checks.matchAll(/```bash([\s\S]*?)```/g)].map(
      (match) => match[1],
    );
    expect(bashBlocks.length).toBeGreaterThan(0);
    const runnable = bashBlocks.join("\n");

    const scriptNames = [...runnable.matchAll(/bun run ([\w:-]+)/g)].map(
      (match) => match[1],
    );
    expect(scriptNames.length).toBeGreaterThan(0);
    const packageJson = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(missing(scriptNames, Object.keys(packageJson.scripts))).toEqual([]);

    // Every leg the skill runs is a leg CI runs too.
    const linting = readFileSync(
      join(root, ".github/workflows/linting.yml"),
      "utf8",
    );
    const matrixCommands = [...linting.matchAll(/^\s*- "([\w:-]+)"\s*$/gm)].map(
      (match) => match[1],
    );
    expect(matrixCommands.length).toBeGreaterThan(0);
    expect(missing(scriptNames, matrixCommands)).toEqual([]);

    const scriptPaths = [
      ...runnable.matchAll(/(?:bun|bash) (scripts\/[\w./-]+)/g),
    ].map((match) => match[1]);
    expect(scriptPaths.length).toBeGreaterThan(0);
    expect(scriptPaths.filter((path) => !exists(path))).toEqual([]);
  });
});

describe("agent and contributor doc links resolve", () => {
  const docs = [
    "AGENTS.md",
    "GEMINI.md",
    ".github/copilot-instructions.md",
    ".claude/agents/tv-validator.md",
    "CONTRIBUTING.md",
    ".claude/skills/review-pr/SKILL.md",
    ".claude/skills/review-pr/references/lenses.md",
  ];

  test("relative links and internal anchors resolve", () => {
    const broken: string[] = [];
    let linkCount = 0;
    for (const doc of docs) {
      const filePath = join(root, doc);
      const text = withoutFences(readFileSync(filePath, "utf8"));
      const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map(
        (match) => match[1],
      );
      // GEMINI.md imports AGENTS.md with an @path directive, not a link.
      links.push(
        ...[...text.matchAll(/^@(\.?\/?[^\s]+)$/gm)].map((match) => match[1]),
      );
      linkCount += links.length;
      for (const target of links) {
        if (/^(https?:|mailto:)/.test(target)) continue;
        const [filePart, anchor] = target.split("#");
        const resolved =
          filePart === "" ? filePath : resolve(dirname(filePath), filePart);
        if (!existsSync(resolved)) {
          broken.push(`${doc}: ${target}`);
          continue;
        }
        if (anchor) {
          const targetText = readFileSync(resolved, "utf8");
          const targetSlugs = new Set(
            [...targetText.matchAll(/^#{1,6} (.+)$/gm)].map((match) =>
              githubSlug(match[1]),
            ),
          );
          if (!targetSlugs.has(anchor)) {
            broken.push(`${doc}: ${target}`);
          }
        }
      }
    }
    expect(linkCount).toBeGreaterThan(0);
    expect(broken).toEqual([]);
  });
});
