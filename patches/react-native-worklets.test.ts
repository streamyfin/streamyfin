import fs, {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { transformSync } from "@babel/core";

// Pins the react-native-worklets patch, which keeps hermesc from blocking a build.
//
// The Babel plugin starts hermesc once per worklet, about 860 times a bundle, and
// waits for it with no time limit. It sent the worklet through a unix socket, and
// macOS sometimes loses the wake-up that tells a reader its input has ended:
// hermesc never returned, and the build stayed stuck until CI killed it half an
// hour later. The patch hands the worklet over as a file. As a safety net, it also
// gives each run a time limit, and starts it again when the limit is reached.
//
// The patch is keyed to one version and silently stops applying to any other,
// so after a bump the version spec fails first. Regenerate the patch with
// `bun patch react-native-worklets`, unless upstream has fixed it by then.

const root = path.dirname(
  require.resolve("react-native-worklets/package.json"),
);

// Long enough for a busy machine, short where runs are meant to hang.
const ENOUGH_MS = 10_000;
const HANG_LIMIT_MS = 1000;

let dir: string;
let inputs: jest.SpyInstance;
let worklets = 0;

// A new one each time: the plugin compiles the same worklet only once.
const worklet = (returned: string) =>
  `function grow(size, by = ${++worklets}) { 'worklet'; return ${returned}; }
  export default grow;`;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "hermesc-"));
  jest.spyOn(console, "warn").mockImplementation(() => {});
  inputs = jest.spyOn(fs, "mkdtempSync");
});

afterEach(() => {
  // Whatever became of the run, the file it read is gone.
  const left = inputs.mock.results.filter(({ value }) => existsSync(value));
  expect(left).toEqual([]);
  jest.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Stands in for hermesc. Each run adds its pid to a file, then `script` decides,
 * with `$run` holding the number of this run.
 */
const fakeHermesc = (script: string) => {
  const binary = path.join(dir, "hermesc");
  writeFileSync(
    binary,
    `#!/bin/sh\necho $$ >> "${dir}/pids"\nrun=$(($(wc -l < "${dir}/pids")))\n${script}\n`,
  );
  chmodSync(binary, 0o755);
  return binary;
};

const HANG = "exec sleep 20";
const COMPILE = "cat > /dev/null; printf HBC";

const runs = () =>
  existsSync(`${dir}/pids`)
    ? readFileSync(`${dir}/pids`, "utf8").trim().split("\n").map(Number)
    : [];

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const compile = (
  binary: string,
  timeout = ENOUGH_MS,
  source = worklet("size * by"),
) =>
  transformSync(source, {
    babelrc: false,
    configFile: false,
    filename: path.join(dir, "worklet.js"),
    envName: "production",
    parserOpts: { plugins: ["jsx"] },
    plugins: [
      [
        path.join(root, "plugin"),
        {
          hermesBytecode: true,
          extraPlugins: ["@babel/plugin-syntax-jsx"],
          getHBCBinary: () => binary,
          hermescTimeout: timeout,
          hermescAttempts: 3,
        },
      ],
    ],
  })?.code ?? "";

// "HBC", as the plugin writes it in the bundle.
const BYTECODE = /bytecode:\s*new Uint8Array\(\[72,\s*66,\s*67\]\)/;

it("keys the patch to the installed react-native-worklets", () => {
  const { version } = require("react-native-worklets/package.json");
  expect(Object.keys(require("@/package.json").patchedDependencies)).toContain(
    `react-native-worklets@${version}`,
  );
});

it("starts hermesc once when it answers", () => {
  expect(compile(fakeHermesc(COMPILE))).toMatch(BYTECODE);
  expect(runs()).toHaveLength(1);
});

it("gives hermesc the worklet as a file, not through a socket", () => {
  const code = compile(
    fakeHermesc(`[ -f /dev/stdin ] && grep -q "size\\*by" && printf HBC`),
  );
  expect(code).toMatch(BYTECODE);
  expect(inputs).toHaveBeenCalledTimes(1);
});

it("starts hermesc again when a run hangs, and keeps the bytecode", () => {
  const binary = fakeHermesc(`[ $run = 1 ] && ${HANG}\n${COMPILE}`);
  expect(compile(binary, HANG_LIMIT_MS)).toMatch(BYTECODE);
  expect(runs()).toHaveLength(2);
  expect(runs().filter(alive)).toEqual([]);
});

it("does not start hermesc again on a compile error", () => {
  const code = compile(fakeHermesc("cat > /dev/null; echo nope >&2; exit 1"));
  expect(code).not.toContain("bytecode");
  expect(code).toContain("code:");
  expect(runs()).toHaveLength(1);
});

it("still compiles a worklet with JSX, after hermesc refused it once", () => {
  const binary = fakeHermesc(
    `if grep -q "<View"; then echo "JSX is off" >&2; exit 1; fi\nprintf HBC`,
  );
  const code = compile(binary, ENOUGH_MS, worklet("<View size={size} />"));
  expect(code).toMatch(BYTECODE);
  expect(runs()).toHaveLength(2);
});

// Last: the plugin remembers it, and refuses every worklet that follows.
it("fails the build when every run hangs, and leaves none behind", () => {
  const binary = fakeHermesc(HANG);
  let message = "";
  try {
    compile(binary, HANG_LIMIT_MS);
  } catch (error) {
    message = String(error);
  }
  expect(message).toContain("did not finish within 1 s, 3 of 3 times");
  expect(message).toContain(`a worklet of ${path.join(dir, "worklet.js")}`);
  expect(message).toContain("Run the build again.");
  expect(message).toContain(binary);
  expect(runs()).toHaveLength(3);
  expect(runs().filter(alive)).toEqual([]);

  // The next worklet does not wait for its own attempts.
  expect(() => compile(binary, HANG_LIMIT_MS)).toThrow("3 of 3 times");
  expect(runs()).toHaveLength(3);
});
