import { pluginLines } from "./lintProbes";

const IMPORTS = `import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SafeAreaView, useSafeAreaInsets as useRawInsets } from 'react-native-safe-area-context';
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { EdgeInsets } from "react-native-safe-area-context";
import { useSafeAreaInsets as useOtherInsets } from "another-package";
`;

const LOCAL_HOOK = `import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
const insets = useSafeAreaInsets();`;

const NAMESPACE = `import * as nativeArea from "react-native-safe-area-context";
import * as otherArea from "another-package";
const view = nativeArea.SafeAreaView;
const native = nativeArea.useSafeAreaInsets();
const computed = nativeArea["useSafeAreaInsets"]();
const other = otherArea.useSafeAreaInsets();
`;

const COMMONJS = `const { useSafeAreaInsets: useRawInsets } = require("react-native-safe-area-context");
const raw = require("react-native-safe-area-context").useSafeAreaInsets();
const area = require("react-native-safe-area-context");
const insets = area.useSafeAreaInsets();
const { SafeAreaView } = require("react-native-safe-area-context");
`;

const lines = pluginLines(
  [
    { dir: "components", name: "InsetsImportsProbe.tsx", content: IMPORTS },
    { dir: "components", name: "LocalInsetsProbe.tsx", content: LOCAL_HOOK },
    { dir: "providers", name: "InsetsNamespaceProbe.ts", content: NAMESPACE },
    { dir: "packages", name: "InsetsRequireProbe.js", content: COMMONJS },
    { dir: "hooks", name: "InsetsBoundaryProbe.test.ts", content: IMPORTS },
  ],
  ["hooks/useSafeAreaInsets.ts"],
);

test("flags named and aliased imports from the safe-area package", () => {
  expect(lines["InsetsImportsProbe.tsx"]).toEqual([1, 2]);
});

test("allows the app's hook with the same name", () => {
  expect(lines["LocalInsetsProbe.tsx"]).toEqual([]);
});

test("flags namespace access to the safe-area hook", () => {
  expect(lines["InsetsNamespaceProbe.ts"]).toEqual([4, 5]);
});

test("flags CommonJS access to the safe-area hook", () => {
  expect(lines["InsetsRequireProbe.js"]).toEqual([1, 2, 4]);
});

test("allows the platform hook and native test boundaries to access the raw hook", () => {
  expect(lines["useSafeAreaInsets.ts"]).toEqual([]);
  expect(lines["InsetsBoundaryProbe.test.ts"]).toEqual([]);
});
