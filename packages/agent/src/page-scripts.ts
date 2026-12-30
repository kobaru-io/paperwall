/**
 * Reads the scripts of a page without running them.
 *
 * What these functions return decides who gets paid, so the page is read with
 * the same rules a browser follows: text, comments, attributes, templates and
 * JSON blocks that merely look like code are not scripts.
 */

import { parse as parseJs, type Expression, type Node, type ObjectExpression } from 'acorn';
import { parse as parseHtml, type DefaultTreeAdapterTypes } from 'parse5';

// -- Types ---

export interface PageScript {
  /** Attribute values by lowercase name. */
  readonly attributes: ReadonlyMap<string, string>;
  readonly code: string;
  readonly isModule: boolean;
}

// -- Limits ---

/** Largest page and largest script read, in characters. */
const MAX_HTML_LENGTH = 5_000_000;
const MAX_CODE_LENGTH = 500_000;

/** Same list browsers use, apart from legacy names. Everything else is data. */
const JAVASCRIPT_TYPES: ReadonlySet<string> = new Set([
  '', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript',
]);

// -- Public API ---

/** Returns the scripts a browser would run, in page order. */
export function findScripts(html: string): PageScript[] {
  if (html.length > MAX_HTML_LENGTH || !/<script/i.test(html)) return [];

  const scripts: PageScript[] = [];
  const pending: DefaultTreeAdapterTypes.Node[] = [parseHtml(html)];

  // The content of a <template> is not among its child nodes, so it is skipped
  for (let node = pending.pop(); node; node = pending.pop()) {
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]!);
    }
    if (node.nodeName !== 'script' || !('attrs' in node)) continue;

    const attributes = new Map(node.attrs.map(({ name, value }) => [name, value]));
    const type = (attributes.get('type') ?? '').trim().toLowerCase();
    if (!JAVASCRIPT_TYPES.has(type)) continue;

    scripts.push({
      attributes,
      code: node.childNodes.map((child) => ('value' in child ? child.value : '')).join(''),
      isModule: type === 'module',
    });
  }

  return scripts;
}

/** Marks a value that is present but not written as a plain value. */
export const UNREADABLE = Symbol('unreadable');

/**
 * Returns the config object of every `Paperwall.init({ ... })` call in a script,
 * in source order. Strings, booleans, arrays and nested objects are read, null
 * and undefined become null, and everything else becomes UNREADABLE. A config that spreads another object or
 * computes a key is left out, because any of its values could be replaced.
 */
export function findInitConfigs(code: string, isModule: boolean): Array<Record<string, unknown>> {
  if (code.length > MAX_CODE_LENGTH || !code.includes('Paperwall')) return [];

  let program: Node;
  try {
    program = parseJs(code, { ecmaVersion: 'latest', sourceType: isModule ? 'module' : 'script' });
  } catch {
    // Syntax error: the browser does not run this script either
    return [];
  }

  const calls: ObjectExpression[] = [];
  const pending: unknown[] = [program];
  while (pending.length > 0) {
    const value = pending.pop();
    if (!isNode(value)) continue;
    const config = initArgument(value);
    if (config) calls.push(config);
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) for (const item of child) pending.push(item);
      else pending.push(child);
    }
  }

  return calls
    .sort((a, b) => a.start - b.start)
    .map(readObject)
    .filter((config) => config !== null);
}

// -- Internal Helpers ---

function isNode(value: unknown): value is Expression {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
}

/** The object passed to `Paperwall.init()`, `window.Paperwall.init()` or `Paperwall.Paperwall.init()`. */
function initArgument(node: Expression): ObjectExpression | null {
  if (node.type !== 'CallExpression') return null;
  const { callee } = node;
  if (callee.type !== 'MemberExpression' || callee.computed) return null;
  if (callee.property.type !== 'Identifier' || callee.property.name !== 'init') return null;

  const owner = callee.object;
  const name = owner.type === 'Identifier'
    ? owner.name
    : owner.type === 'MemberExpression' && !owner.computed && owner.property.type === 'Identifier'
      ? owner.property.name
      : undefined;
  if (name !== 'Paperwall') return null;

  const [config] = node.arguments;
  return config?.type === 'ObjectExpression' ? config : null;
}

function readObject(node: ObjectExpression): Record<string, unknown> | null {
  const result: Record<string, unknown> = Object.create(null);
  for (const property of node.properties) {
    if (property.type === 'SpreadElement' || property.computed) return null;
    const { key } = property;
    const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : undefined;
    if (name === undefined) return null;
    result[name] = property.shorthand || property.kind !== 'init' ? UNREADABLE : readValue(property.value);
  }
  return result;
}

function readValue(node: Expression): unknown {
  if (node.type === 'Identifier' && node.name === 'undefined') return null;
  if (node.type === 'Literal') {
    if (node.raw === 'null') return null;
    return typeof node.value === 'string' || typeof node.value === 'boolean' ? node.value : UNREADABLE;
  }
  if (node.type === 'TemplateLiteral') {
    return node.expressions.length === 0 ? node.quasis[0]?.value.cooked ?? UNREADABLE : UNREADABLE;
  }
  if (node.type === 'ObjectExpression') return readObject(node) ?? UNREADABLE;
  if (node.type === 'ArrayExpression') {
    return node.elements.map((element) =>
      element === null || element.type === 'SpreadElement' ? UNREADABLE : readValue(element));
  }
  return UNREADABLE;
}
