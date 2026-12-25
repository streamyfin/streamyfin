import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ignore from "ignore";

// A package taken out of the app stays out: a later change that imports it
// again, or mocks it in a spec, would bring back a dependency nothing installs.
// react-native-track-player played music and audiobooks until the audio
// session replaced it.
const REMOVED = ["react-native-track-player"];

const root = __dirname;
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const gitignored = ignore().add(readFileSync(join(root, ".gitignore"), "utf8"));

/** The source files of the repository, outside what git ignores. */
const sourceFiles = (dir = ""): string[] => {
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
    if (
      entry.name === ".git" ||
      entry.name === "node_modules" ||
      gitignored.ignores(`${path}${directory ? "/" : ""}`)
    )
      return [];
    if (directory) return sourceFiles(path);
    return SOURCE_FILE.test(path) ? [path] : [];
  });
};

/** The files among `paths` that import, require or mock `name`. */
const importersOf = (name: string, paths: string[]): string[] => {
  // The specifier as a string literal: an import, a require, or a jest.mock.
  const specifier = new RegExp(`["'\`]${name}(/[^"'\`]*)?["'\`]`);
  return paths.filter((path) => {
    let text: string;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch (error) {
      // Gone since the walk listed it: another test's temporary file.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    return specifier.test(text);
  });
};

describe.each(REMOVED)("%s, removed", (name) => {
  test("nothing imports it", () => {
    const importers = importersOf(
      name,
      sourceFiles().filter((path) => path !== "removedDependencies.test.ts"),
    );
    // A non-empty list here names the files that still use the package.
    expect(importers).toEqual([]);
  });

  // The lint specs write a probe in components/tv/.lint-probe-* and remove it
  // while this walk, in another worker, may have listed it: reading it then
  // failed with ENOENT (seen 2026-12-20).
  test("passes over a file removed between the walk and its read", () => {
    expect(
      importersOf(name, [
        "components/tv/.lint-probe-gone/Probe.tsx",
        "removedDependencies.test.ts",
      ]),
    ).toEqual(["removedDependencies.test.ts"]);
  });

  test("package.json neither installs nor patches it", () => {
    const pkg = readFileSync(join(root, "package.json"), "utf8");
    expect(pkg).not.toContain(`"${name}`);
  });
});
