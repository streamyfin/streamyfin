import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isGlobalInput,
  readScope,
  scenariosFromListTests,
} from "./reassure-scope";

describe("isGlobalInput", () => {
  it.each([
    "package.json",
    "bun.lock",
    "patches/react-native.patch",
    "jest.config.js",
    "jest.perf.config.js",
    "babel.config.js",
    "i18n.ts",
    "test-utils/perfSetup.ts",
    "scripts/reassure-report.ts",
    ".github/workflows/perf.yml",
    ".github/workflows/perf-comment.yml",
    "tsconfig.json",
    "tsconfig.base.json",
  ])("treats %s as global", (file) => {
    expect(isGlobalInput(file)).toBe(true);
  });

  it.each([
    "components/home/Home.tsx",
    "app/(auth)/(tabs)/_layout.tsx",
    "nested/package.json",
    "scripts/build-ios.ts",
    ".github/workflows/build.yml",
    "docs/tsconfig.json",
  ])("does not treat %s as global", (file) => {
    expect(isGlobalInput(file)).toBe(false);
  });
});

describe("scenariosFromListTests", () => {
  const cwd = join("/", "repo");

  it("keeps performance scenarios, makes them relative, and deduplicates them", () => {
    expect(
      scenariosFromListTests(
        [
          join(cwd, "components/Home.perf-test.tsx"),
          join(cwd, "components/Home.test.tsx"),
          join(cwd, "utils/query.perf-test.ts"),
          join(cwd, "components/Home.perf-test.tsx"),
          "",
        ].join("\n"),
        cwd,
      ),
    ).toEqual(["components/Home.perf-test.tsx", "utils/query.perf-test.ts"]);
  });

  it("is empty when related tests include no scenario", () => {
    expect(
      scenariosFromListTests(`${join(cwd, "components/Home.test.tsx")}\n`, cwd),
    ).toEqual([]);
  });
});

describe("readScope", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "reassure-scope-"));
    mkdirSync(join(directory, ".reassure"));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("is undefined when the scope file asks for every scenario", () => {
    writeFileSync(join(directory, ".reassure", "scope.txt"), "all\n");
    expect(readScope(directory)).toBeUndefined();
  });

  it("is empty when no scenario is affected", () => {
    writeFileSync(join(directory, ".reassure", "scope.txt"), "");
    expect(readScope(directory)).toEqual([]);
  });

  it("returns the scoped paths", () => {
    writeFileSync(
      join(directory, ".reassure", "scope.txt"),
      "components/Home.perf-test.tsx\nutils/query.perf-test.ts\n",
    );
    expect(readScope(directory)).toEqual([
      "components/Home.perf-test.tsx",
      "utils/query.perf-test.ts",
    ]);
  });
});
