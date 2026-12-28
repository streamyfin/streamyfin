import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

const SETTINGS = resolve(__dirname, "settings.ts");

// The plugin's settings generator reads `defaultValues` from this file's text,
// one written-out property per setting. A spread is a default it cannot see:
// it stops, and the plugin parity check then compares nothing.
describe("defaultValues in settings.ts", () => {
  it("writes every default out, with no spread", () => {
    const file = ts.createSourceFile(
      SETTINGS,
      readFileSync(SETTINGS, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    let spreads: string[] | undefined;
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        node.name.getText(file) === "defaultValues" &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        spreads = node.initializer.properties
          .filter(ts.isSpreadAssignment)
          .map((property) => property.getText(file));
      }
      ts.forEachChild(node, visit);
    };
    visit(file);

    expect(spreads).toEqual([]);
  });
});
