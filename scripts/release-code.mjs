import ts from "typescript";
import { Window } from "happy-dom";

const literal = (node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;
const localFile = (value) => typeof value === "string" && value.trim() === value && value.length > 0 &&
  !/[\\\u0000-\u0020]/.test(value) && !value.startsWith("//") && !/^[a-z][a-z\d+.-]*:/i.test(value);
const localModule = (value) => localFile(value) && /^(?:\.\.?\/|\/)/.test(value);

function unwrap(node) {
  while (node && ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

function callName(expression) {
  expression = unwrap(expression);
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.CommaToken) return callName(expression.right);
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    if (["call", "apply", "bind"].includes(expression.name.text)) return callName(expression.expression);
    return expression.name.text;
  }
  if (ts.isElementAccessExpression(expression)) return literal(unwrap(expression.argumentExpression));
  return undefined;
}

function safeInjection(argument) {
  const options = unwrap(argument);
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  let hasCode = false;
  for (const property of options.properties) {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return false;
    const key = ts.isIdentifier(property.name) ? property.name.text : literal(property.name);
    if (!key) return false;
    const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
    if (key === "code") return false;
    if (key === "files") {
      const files = unwrap(value);
      if (!files || !ts.isArrayLiteralExpression(files) || !files.elements.length ||
          !files.elements.every((file) => localFile(literal(unwrap(file))))) return false;
      hasCode = true;
    }
    if (key === "func") {
      const func = unwrap(value);
      if (!func || !(ts.isArrowFunction(func) || ts.isFunctionExpression(func))) return false;
      hasCode = true;
    }
  }
  return hasCode;
}

export function codeProblems(source) {
  const problems = [];
  if (/\b(?:__DEV__|dev-reload)\b|dev-build\.json|dev-extension-id\.txt/.test(source)) problems.push("開発用コード");
  const tree = ts.createSourceFile("release.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (tree.parseDiagnostics.length) problems.push("JS 構文エラー");
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
        !localModule(literal(node.moduleSpecifier))) problems.push("リモート import");
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = callName(node.expression);
      const args = node.arguments ?? [];
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (dynamicImport && !localModule(literal(unwrap(args[0]))) || name === "importScripts" &&
          (!args.length || !args.every((arg) => localFile(literal(unwrap(arg)))))) {
        problems.push("リモート import");
      }
      if (name === "executeScript" && !safeInjection(args[0])) problems.push("外部または未確定の executeScript");
      if (name === "eval" || name === "Function" || (["setTimeout", "setInterval"].includes(name) && literal(unwrap(args[0])) !== undefined)) {
        problems.push("eval 系コード");
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return [...new Set(problems)];
}

function safeImportMap(source) {
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const mappings = (value) => object(value) && Object.values(value).every((target) => target === null || localModule(target));
  try {
    const map = JSON.parse(source);
    return object(map) && (map.imports === undefined || mappings(map.imports)) &&
      (map.scopes === undefined || object(map.scopes) && Object.entries(map.scopes).every(([scope, values]) => localModule(scope) && mappings(values)));
  } catch {
    return false;
  }
}

export function htmlProblems(source) {
  const window = new Window({ settings: {
    disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true,
    disableCSSFileLoading: true, disableIframePageLoading: true,
  } });
  const document = new window.DOMParser().parseFromString(source, "text/html");
  const problems = [];
  const base = document.querySelector("base[href]")?.getAttribute("href");
  if (base !== undefined && base !== null && !localFile(base)) problems.push("外部 base URL");
  for (const script of document.querySelectorAll("script")) {
    if (script.hasAttribute("src") && !localFile(script.getAttribute("src"))) problems.push("リモート script");
    const type = script.getAttribute("type")?.trim().toLowerCase();
    if (type === "importmap" && !safeImportMap(script.textContent)) problems.push("外部または不正な import map");
    if (!type || type === "module" || /^(?:text|application)\/(?:java|ecma)script$/.test(type)) {
      problems.push(...codeProblems(script.textContent));
    }
  }
  return [...new Set(problems)];
}
