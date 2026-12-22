import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

const sourceRoot = resolve(import.meta.dirname, "../src");
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
  );
}
function runtimeImports(file: string): string[] {
  const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  return ast.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    if (!statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) return [];
      if (
        clause &&
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.every((element) => element.isTypeOnly)
      )
        return [];
    } else if (statement.isTypeOnly) return [];
    const specifier = statement.moduleSpecifier.text;
    return specifier.startsWith(".") ? [resolve(dirname(file), specifier.replace(/\.js$/, ".ts"))] : [];
  });
}

test("the entire API has no static runtime import cycles", () => {
  const graph = new Map(files(sourceRoot).map((file) => [file, runtimeImports(file)]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cycles: string[][] = [];
  function visit(file: string, path: string[]) {
    if (visiting.has(file)) {
      cycles.push([...path.slice(path.indexOf(file)), file].map((item) => relative(sourceRoot, item)));
      return;
    }
    if (visited.has(file)) return;
    visiting.add(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency, [...path, file]);
    visiting.delete(file);
    visited.add(file);
  }
  for (const file of graph.keys()) visit(file, []);
  expect(cycles).toEqual([]);
});

test("only the application entry point imports HTTP routes from another domain", () => {
  const forbidden = files(sourceRoot).flatMap((file) =>
    runtimeImports(file)
      .filter((dependency) => dependency.endsWith("/routes.ts") && dirname(dependency) !== dirname(file))
      .filter(() => relative(sourceRoot, file) !== "app.ts")
      .map((dependency) => `${relative(sourceRoot, file)} -> ${relative(sourceRoot, dependency)}`),
  );
  expect(forbidden).toEqual([]);
});
