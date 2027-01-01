import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

// NativeWind only styles what it wraps: a className anywhere else does nothing,
// and nothing says so. React Native's own components are the bare ones, their
// styled versions come from the engine. See docs/conventions/styling.md.
const ROOT = join(__dirname, "..");

/** React Native's components that the engine wraps, one file each. */
const ENGINE = "react-native-css/components";
const STYLED = new Set(
  readdirSync(join(ROOT, "node_modules/react-native-css/src/components"))
    .filter((file) => /^[A-Z]\w+\.tsx$/.test(file))
    .map((file) => file.replace(".tsx", "")),
);

const parse = (path: string, source = readFileSync(path, "utf8")) =>
  ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);

/** Each local name of an import, with where it comes from and what it is there. */
const importsOf = (file: ts.SourceFile) => {
  const imports = new Map<string, { from: string; name: string }>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const from = (statement.moduleSpecifier as ts.StringLiteral).text;
    const clause = statement.importClause;
    if (clause?.name) imports.set(clause.name.text, { from, name: "default" });
    const named = clause?.namedBindings;
    if (named && ts.isNamedImports(named)) {
      for (const { name, propertyName } of named.elements) {
        imports.set(name.text, {
          from,
          name: (propertyName ?? name).text,
        });
      }
    }
  }
  return imports;
};

const isWrapped = (node: ts.Node | undefined) =>
  !!node && /\bwithClassName(?:<.*>)?\(/s.test(node.getText());

/** Whether a file makes this name, or its default export, with withClassName. */
const makes = (file: ts.SourceFile, name: string): boolean =>
  file.statements.some((statement) => {
    if (ts.isExportAssignment(statement) && name === "default") {
      return (
        isWrapped(statement.expression) ||
        (ts.isIdentifier(statement.expression) &&
          makes(file, statement.expression.text))
      );
    }
    return (
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        (declaration) =>
          declaration.name.getText() === name &&
          isWrapped(declaration.initializer),
      )
    );
  });

/** The file a path of ours points at, and its TV variant when it has one. */
const filesOf = (path: string, from: string) => {
  const base = from.startsWith("@/")
    ? join(ROOT, from.slice(2))
    : join(dirname(path), from);
  return [".tsx", ".tv.tsx", "/index.tsx"]
    .map((extension) => base + extension)
    .filter(existsSync);
};

/** It picks the engine itself, to spare a layer per element: see its test. */
const isOurText = (path: string, name: string) =>
  name === "Text" && path === join(ROOT, "components/common/Text.tsx");

const problemWith = (tag: string, file: ts.SourceFile) => {
  const [root, member] = tag.split(".");
  const imported = importsOf(file).get(root);
  if (!imported) {
    return makes(file, root) ? undefined : "wrap it in withClassName";
  }
  const { from, name } = imported;
  if (from === "react-native" || from === ENGINE) {
    if (member || !STYLED.has(name)) return "use style";
    return from === ENGINE
      ? undefined
      : `import ${name} from "${ENGINE}" instead of "react-native"`;
  }
  if (!/^(?:@\/|\.)/.test(from)) return "use style";
  const files = filesOf(file.fileName, from);
  return files.length > 0 &&
    files.every((path) => isOurText(path, name) || makes(parse(path), name))
    ? undefined
    : `wrap it in withClassName, in ${from}`;
};

/** An object's own className: a variable spread into it cannot be read here. */
const isClassNameProperty = (node: ts.Node): boolean =>
  ts.isObjectLiteralElement(node) &&
  !!node.name &&
  (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
  node.name.text === "className";

/** Whether what is spread is an object written there, with a className in it. */
const spreadsClassName = (node: ts.Expression): boolean => {
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.some(
      (property) =>
        isClassNameProperty(property) ||
        (ts.isSpreadAssignment(property) &&
          spreadsClassName(property.expression)),
    );
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
    return spreadsClassName(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    return spreadsClassName(node.whenTrue) || spreadsClassName(node.whenFalse);
  }
  return (
    ts.isBinaryExpression(node) &&
    (spreadsClassName(node.left) || spreadsClassName(node.right))
  );
};

const check = (path: string, source?: string) => {
  const file = parse(path, source);
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const carries = node.attributes.properties.some((attribute) =>
        ts.isJsxAttribute(attribute)
          ? attribute.name.getText() === "className"
          : spreadsClassName(attribute.expression),
      );
      const tag = node.tagName.getText();
      const problem = carries && problemWith(tag, file);
      if (problem) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        const where = path.replace(`${ROOT}/`, "");
        problems.push(`${where}:${line + 1} <${tag}>: ${problem}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return problems;
};

const isPlus = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind === ts.SyntaxKind.PlusToken;

/** The pieces of a + b + c, in order. */
const piecesOf = (node: ts.Expression): ts.Expression[] =>
  isPlus(node) ? [...piecesOf(node.left), ...piecesOf(node.right)] : [node];

/** The texts a piece can start or end with, undefined where only a run tells. */
const edgesOf = (
  node: ts.Expression,
  side: "start" | "end",
): (string | undefined)[] => {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    const { head, templateSpans } = node;
    const { text } =
      side === "start" ? head : templateSpans[templateSpans.length - 1].literal;
    return [text || undefined];
  }
  if (ts.isParenthesizedExpression(node)) return edgesOf(node.expression, side);
  if (ts.isConditionalExpression(node)) {
    return [...edgesOf(node.whenTrue, side), ...edgesOf(node.whenFalse, side)];
  }
  if (isPlus(node)) {
    return edgesOf(side === "start" ? node.left : node.right, side);
  }
  return [undefined];
};

/** Whether two pieces can meet without a space, as far as their texts tell. */
const isGlued = (left: ts.Expression, right: ts.Expression) =>
  edgesOf(left, "end").some((end) =>
    edgesOf(right, "start").some(
      (start) =>
        (end !== undefined || start !== undefined) &&
        end !== "" &&
        start !== "" &&
        !/\s$/.test(end ?? "") &&
        !/^\s/.test(start ?? ""),
    ),
  );

const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

/** The parts of a node that can end up in the className: not what picks them. */
const valuesOf = (node: ts.Node): ts.Node[] => {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (ts.isElementAccessExpression(node)) return [node.expression];
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    if (COMPARISONS.has(kind)) return [];
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return [node.right];
  }
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => {
    children.push(child);
  });
  return children;
};

/** The names a className glues together from pieces: no rule is made for them. */
const gluedIn = (path: string, source?: string) => {
  const file = parse(path, source);
  const glued: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isTemplateExpression(node)) {
      const before = [
        node.head,
        ...node.templateSpans.map((span) => span.literal),
      ];
      node.templateSpans.forEach((span, index) => {
        if (/\S$/.test(before[index].text) || /^\S/.test(span.literal.text))
          glued.push(
            `${path.replace(`${ROOT}/`, "")}: ${span.expression.getText()}`,
          );
      });
    }
    if (isPlus(node)) {
      const pieces = piecesOf(node);
      if (pieces.slice(1).some((piece, index) => isGlued(pieces[index], piece)))
        glued.push(`${path.replace(`${ROOT}/`, "")}: ${node.getText()}`);
      // The whole chain is read at once, not once per +.
      pieces.forEach(visit);
      return;
    }
    valuesOf(node).forEach(visit);
  };
  const find = (node: ts.Node) => {
    if (
      (ts.isJsxAttribute(node) &&
        /ClassName$|^className$/.test(node.name.getText())) ||
      isClassNameProperty(node)
    )
      visit(node);
    else ts.forEachChild(node, find);
  };
  find(file);
  return glued;
};

const FOLDERS = ["app", "components", "hooks", "modules", "providers"];
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // The lint specs write their probes in components/**/.lint-probe-* and
      // remove them, in another worker, while this scan may be reading them.
      return entry.name.startsWith(".") ? [] : walk(path);
    }
    return /(?<!test)\.tsx$/.test(entry.name) ? [path] : [];
  });

const sources = FOLDERS.flatMap((folder) => walk(join(ROOT, folder)));

describe("className", () => {
  it("only sits on components that read it", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.flatMap((path) => check(path))).toEqual([]);
  });

  // They style the children of the element, which the engine cannot do.
  it("spaces with gap, not with space-* or divide-*", () => {
    const found = sources.flatMap((path) =>
      (
        readFileSync(path, "utf8").match(/\b(?:space|divide)-[xy]-[\w.]+/g) ??
        []
      ).map((name) => `${path.replace(`${ROOT}/`, "")}: ${name}`),
    );
    expect(found).toEqual([]);
  });

  // Tailwind reads the files as text: aspect-[${ratio}] is not a name it knows.
  it("writes each name whole", () => {
    const glued = `const a = <View className={\`p-4 aspect-[\${ratio}] \${size}\`} />`;
    expect(gluedIn(join(ROOT, "app/probe.tsx"), glued)).toEqual([
      "app/probe.tsx: ratio",
    ]);
    expect(sources.flatMap((path) => gluedIn(path))).toEqual([]);
  });

  const gluedInApp = (className: string) =>
    gluedIn(
      join(ROOT, "app/probe.tsx"),
      `const a = <View className={${className}} />`,
    );

  it.each([
    '"bg-" + color + "-500"',
    'color + "-500"',
    '"p-4 bg-" + color',
    '"p-4" + size',
    '"bg-" + (on ? "red" : "blue") + "-500"',
    "`p-4 bg-` + color",
  ])("reports the name glued with + in %s", (className) => {
    expect(gluedInApp(className)).toEqual([`app/probe.tsx: ${className}`]);
  });

  it.each([
    '"p-4 " + size',
    '"p-4" + " m-2"',
    'size + " p-4 " + color',
    '"p-4" + (on ? " m-2" : "")',
    `\`p-4 \${size} \` + color`,
    "sizes[index + 1]",
  ])("lets + join whole names in %s", (className) => {
    expect(gluedInApp(className)).toEqual([]);
  });

  // Text that picks a class is not one.
  it.each([
    'key === "item-" + id ? "p-4" : "p-2"',
    'key === "item-" + id && "p-4"',
    `key === \`item-\${id}\` ? "p-4" : "p-2"`,
    'has("item-" + id) ? "p-4" : "p-2"',
    'sizes["item-" + id]',
  ])("leaves the condition or the key alone in %s", (className) => {
    expect(gluedInApp(className)).toEqual([]);
  });

  it.each([
    'on ? "bg-" + color : "p-2"',
    'on && "bg-" + color',
    'own ?? "bg-" + color',
    'join("p-4", "bg-" + color)',
  ])("still reads the classes in %s", (className) => {
    expect(gluedInApp(className)).toEqual(['app/probe.tsx: "bg-" + color']);
  });

  it("reads the className of a spread object too", () => {
    const source = 'const a = <View {...{ className: "bg-" + color }} />';
    expect(gluedIn(join(ROOT, "app/probe.tsx"), source)).toEqual([
      'app/probe.tsx: "bg-" + color',
    ]);
  });

  const inApp = (source: string) => check(join(ROOT, "app/probe.tsx"), source);

  it.each([
    [
      "a component of ours that is not wrapped",
      'import { Loader } from "@/components/Loader"; <Loader className="p-4" />',
      "wrap it in withClassName, in @/components/Loader",
    ],
    [
      "another component of the file of our Text",
      'import { Label } from "@/components/common/Text"; <Label className="p-4" />',
      "wrap it in withClassName, in @/components/common/Text",
    ],
    [
      "one of the same file",
      'const Row = () => null; <Row className="p-4" />',
      "wrap it in withClassName",
    ],
    [
      "a third-party component",
      'import { BlurView } from "expo-blur"; <BlurView className="p-4" />',
      "use style",
    ],
    [
      "a bare React Native component",
      'import { View } from "react-native"; <View className="p-4" />',
      'import View from "react-native-css/components" instead of "react-native"',
    ],
    [
      "a bare one under another name",
      'import { Text as Label } from "react-native"; <Label className="p-4" />',
      'import Text from "react-native-css/components" instead of "react-native"',
    ],
    [
      "a bare one that gets it from a spread object",
      'import { View } from "react-native"; <View {...{ className: "p-4" }} />',
      'import View from "react-native-css/components" instead of "react-native"',
    ],
    [
      "a bare one that gets it from an object spread on a condition",
      'import { View } from "react-native"; <View {...(on && { "className": "p-4" })} />',
      'import View from "react-native-css/components" instead of "react-native"',
    ],
    [
      "a React Native component the engine only passes on",
      'import { Modal } from "react-native-css/components"; <Modal className="p-4" />',
      "use style",
    ],
    [
      "a React Native component the engine leaves alone",
      'import { Animated } from "react-native"; <Animated.View className="p-4" />',
      "use style",
    ],
  ])("is reported on %s", (_, source, problem) => {
    expect(inApp(source)).toEqual([expect.stringMatching(`: ${problem}$`)]);
  });

  it.each([
    'import { View } from "react-native-css/components"; <View className="p-4" />',
    'import { View } from "react-native"; <View />',
    'import { View } from "react-native-css/components"; <View {...{ className: "p-4" }} />',
    'import { View } from "react-native"; <View {...{ style: { flex: 1 } }} />',
    // What a variable holds cannot be read here.
    'import { View } from "react-native"; <View {...props} />',
    'import { Text as Label } from "@/components/common/Text"; <Label className="p-4" />',
    'import Card from "@/components/seerr/PersonPoster"; <Card className="p-4" />',
    'import { Loader } from "@/components/Loader"; <Loader />',
  ])("is fine in %s", (source) => {
    expect(inApp(source)).toEqual([]);
  });
});
