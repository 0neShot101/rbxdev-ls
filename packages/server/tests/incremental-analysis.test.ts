import { describe, expect, test } from 'bun:test';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { typeToString } from '@analyzer/values';
import { createEmptyGlobalEnvironment } from '@definitions/globals';
import { createDocumentManager } from '@lsp/documents';
import { chunkLineCount } from '@parser/range';

import type { NodeRange } from '@typings/ast';
import type { TypeDiagnostic } from '@typings/checker';
import type { DocumentManager, ParsedDocument } from '@typings/lsp';
import type { TokenPosition } from '@typings/parser';

const serializePosition = (pos: TokenPosition) => ({
  'offset': pos.offset,
  'line': pos.line,
  'column': pos.column,
});

const serializeRange = (range: NodeRange) => ({
  'start': serializePosition(range.start),
  'end': serializePosition(range.end),
});
const serializeDiagnostics = (diagnostics: ReadonlyArray<TypeDiagnostic>) =>
  diagnostics.map(diag => ({
    'message': diag.message,
    'code': diag.code,
    'severity': diag.severity,
    'range': serializeRange(diag.range),
  }));

const snapshot = (parsed: ParsedDocument) => {
  const ast = parsed.ast;
  if (ast === undefined) throw new Error('Expected parsed AST');
  return {
    'lineCount': chunkLineCount(ast),
    'bodyKinds': ast.body.map(stmt => ({
      'kind': stmt.kind,
      'range': serializeRange(stmt.range),
    })),
    'comments': ast.comments.map(comment => ({
      'value': comment.value,
      'isBlock': comment.isBlock,
      'range': serializeRange(comment.range),
    })),
    'chunkRange': serializeRange(ast.range),
    'parseErrors': serializeDiagnostics(parsed.parseErrors),
    'typeErrors': serializeDiagnostics(parsed.typeErrors),
    'allSymbols': [...(parsed.typeCheckResult?.allSymbols.entries() ?? [])].map(([name, type]) => [
      name,
      typeToString(type),
    ]),
    'exportedTypes': [...(parsed.typeCheckResult?.exportedTypes?.entries() ?? [])].map(([name, type]) => [
      name,
      typeToString(type),
    ]),
    'localBindings':
      parsed.typeCheckResult?.environment.localBindings?.map(binding => ({
        'name': binding.symbol.name,
        'type': typeToString(binding.symbol.type),
        'declaration': serializeRange(binding.declaration),
        'visibleFrom': serializePosition(binding.visibleFrom),
        'scopeKind': binding.scope.kind,
      })) ?? [],
  };
};

const assertEquivalentToFresh = (
  manager: DocumentManager,
  uri: string,
  version: number,
  content: string,
): ParsedDocument => {
  const incremental = manager.parseDocument(TextDocument.create(uri, 'luau', version, content));
  const freshManager = createDocumentManager({
    'roblox': undefined,
    'sunc': undefined,
  });
  const fresh = freshManager.parseDocument(TextDocument.create('file:///fresh.luau', 'luau', 1, content));
  expect(snapshot(incremental)).toEqual(snapshot(fresh));
  return incremental;
};

const emptyLoaded = () => createEmptyGlobalEnvironment();

describe('incremental document parsing and analysis', () => {
  const createManager = () => createDocumentManager({ 'roblox': undefined, 'sunc': undefined });

  test('appending and editing trailing single-line and multi-line block comments matches fresh parse', () => {
    const manager = createManager();
    const uri = 'file:///trailing-comments.luau';
    const base = 'local a = 1\nlocal b = a + 2\n';
    assertEquivalentToFresh(manager, uri, 1, base);

    const rev2 = `${base}-- trailing note\n`;
    const p2 = assertEquivalentToFresh(manager, uri, 2, rev2);

    const rev3 = `${base}--[[ multi\nline\nblock comment ]]\n-- second note\n`;
    const p3 = assertEquivalentToFresh(manager, uri, 3, rev3);
    expect(p3.typeCheckResult).toBe(p2.typeCheckResult);

    const rev4 = `${base}-- shortened\n`;
    assertEquivalentToFresh(manager, uri, 4, rev4);
    expect(emptyLoaded().env.classes.size).toBe(0);
  });

  test('adding or removing mode directives forces full re-analysis', () => {
    const manager = createManager();
    const uri = 'file:///mode-directives.luau';
    const base = 'local x: number = "bad"\n';
    const nonstrictDoc = assertEquivalentToFresh(manager, uri, 1, base);
    expect(nonstrictDoc.typeErrors).toEqual([]);

    const strictTop = `--!strict\n${base}`;
    const strictDoc = assertEquivalentToFresh(manager, uri, 2, strictTop);
    expect(strictDoc.typeErrors.length).toBeGreaterThan(0);

    const backToNonstrict = `--!nonstrict\n${base}`;
    const rev3 = assertEquivalentToFresh(manager, uri, 3, backToNonstrict);
    expect(rev3.typeErrors).toEqual([]);

    const nocheckTrailing = `${base}--!nocheck\n`;
    const rev4 = assertEquivalentToFresh(manager, uri, 4, nocheckTrailing);
    expect(rev4.typeCheckResult).toBeUndefined();
  });

  test('adding, modifying, or removing @rbxls-ignore and disable/enable directives matches fresh parse', () => {
    const manager = createManager();
    const uri = 'file:///ignore-directives.luau';
    const base = '--!strict\nlocal x: number = "bad"\n';
    const initial = assertEquivalentToFresh(manager, uri, 1, base);
    expect(initial.typeErrors.length).toBeGreaterThan(0);

    const withTrailingDisable = `${base}-- @rbxls-disable\nlocal y: number = "also bad"\n`;
    const rev2 = assertEquivalentToFresh(manager, uri, 2, withTrailingDisable);
    expect(rev2.typeErrors.length).toBe(1);

    const withEnable = `${withTrailingDisable}-- @rbxls-enable\nlocal z: number = "still bad"\n`;
    const rev3 = assertEquivalentToFresh(manager, uri, 3, withEnable);
    expect(rev3.typeErrors.length).toBe(2);

    const removed = `${base}local y: number = "also bad"\nlocal z: number = "still bad"\n`;
    const rev4 = assertEquivalentToFresh(manager, uri, 4, removed);
    expect(rev4.typeErrors.length).toBe(3);

    const trailingIgnore = '--!strict\nlocal ok = 1\n-- @rbxls-ignore\n';
    assertEquivalentToFresh(manager, uri, 5, trailingIgnore);
    assertEquivalentToFresh(manager, uri, 6, `${trailingIgnore}-- extra trailing\n`);
  });

  test('adding and editing --- doc comments keeps doc types and comments exact', () => {
    const manager = createManager();
    const uri = 'file:///doc-comments.luau';
    const base = [
      'local a = 1',
      'local b = 2',
      'local c = 3',
      'local d = 4',
      'local e = 5',
      '--- @param x number',
      '--- @return string',
      'local function greet(x)',
      '  return tostring(x)',
      'end',
    ].join('\n');
    assertEquivalentToFresh(manager, uri, 1, base);

    const editedDoc = base.replace('--- @return string', '--- @return number');
    assertEquivalentToFresh(manager, uri, 2, editedDoc);

    const trailingDoc = `${editedDoc}\n--- trailing doc comment\n`;
    assertEquivalentToFresh(manager, uri, 3, trailingDoc);
  });

  test('appending call continuations or binary operators after the last statement never skips parsing', () => {
    const manager = createManager();
    const uri = 'file:///continuation.luau';
    const base = [
      'local a = 1',
      'local b = 2',
      'local c = 3',
      'local d = 4',
      'local e = 5',
      'local function id(v) return v end',
      'local out = id',
    ].join('\n');
    assertEquivalentToFresh(manager, uri, 1, base);

    const withCallContinuation = `${base}\n(42)\n`;
    assertEquivalentToFresh(manager, uri, 2, withCallContinuation);

    const numericBase = [
      'local a = 1',
      'local b = 2',
      'local c = 3',
      'local d = 4',
      'local e = 5',
      'local total = 10',
    ].join('\n');
    assertEquivalentToFresh(manager, uri, 3, numericBase);
    assertEquivalentToFresh(manager, uri, 4, `${numericBase}\n+ 5\n`);
  });

  test('appending an unclosed block comment or syntax error reports identical parse errors', () => {
    const manager = createManager();
    const uri = 'file:///syntax-errors.luau';
    const base = 'local a = 1\nlocal b = 2\nlocal c = 3\nlocal d = 4\nlocal e = 5\n';
    assertEquivalentToFresh(manager, uri, 1, base);

    const unclosedBlock = `${base}--[[ unclosed comment`;
    const rev2 = assertEquivalentToFresh(manager, uri, 2, unclosedBlock);
    expect(rev2.parseErrors.length).toBeGreaterThanOrEqual(0);

    const syntaxError = `${base}local broken =\n`;
    const rev3 = assertEquivalentToFresh(manager, uri, 3, syntaxError);
    expect(rev3.parseErrors.length).toBeGreaterThan(0);

    const fixed = `${base}local fixed = 42\n`;
    const rev4 = assertEquivalentToFresh(manager, uri, 4, fixed);
    expect(rev4.parseErrors).toEqual([]);
  });

  test('editing inside a function in the lower half of a multi-statement file matches fresh analysis', () => {
    const manager = createManager();
    const uri = 'file:///prefix-reuse.luau';
    const lines = [
      '--!strict',
      'local s1 = 1',
      'local s2 = 2',
      'local s3 = 3',
      'local s4 = 4',
      'local s5 = 5',
      'local function compute(x: number): number',
      '  local doubled = x * 2',
      '  return doubled',
      'end',
      'export type PublicResult = { value: number }',
      'local answer = compute(s5)',
    ];
    const initial = lines.join('\n');
    assertEquivalentToFresh(manager, uri, 1, initial);

    const editedBody = initial.replace('local doubled = x * 2', 'local doubled = x * 3 + s1');
    assertEquivalentToFresh(manager, uri, 2, editedBody);

    const brokenReturn = editedBody.replace('return doubled', 'return "oops"');
    const rev3 = assertEquivalentToFresh(manager, uri, 3, brokenReturn);
    expect(rev3.typeErrors.length).toBeGreaterThan(0);

    const truncated = lines.slice(0, 7).concat(['  return x', 'end']).join('\n');
    assertEquivalentToFresh(manager, uri, 4, truncated);
  });

  test('multi-block return function files reuse unchanged leading blocks and prefix journal cleanly', () => {
    const manager = createManager();
    const uri = 'file:///multi-block.luau';
    const makeBlock = (index: number, bodyLine: string) =>
      `return function()\n  local v${index}: number = ${bodyLine}\n  return v${index}\nend`;

    const v1 = [makeBlock(0, '1'), makeBlock(1, '2'), makeBlock(2, '3'), makeBlock(3, '4'), makeBlock(4, '5')].join(
      '\n',
    );
    const p1 = assertEquivalentToFresh(manager, uri, 1, v1);

    const v2 = v1.replace('local v4: number = 5', 'local v4: number = 500');
    const p2 = assertEquivalentToFresh(manager, uri, 2, v2);
    expect(p2.ast?.body[0]).toBe(p1.ast?.body[0]);
    expect(p2.ast?.body[3]).toBe(p1.ast?.body[3]);

    const v3 = v2.replace('local v2: number = 3', 'local v2: number = 300');
    const p3 = assertEquivalentToFresh(manager, uri, 3, v3);
    expect(p3.ast?.body[0]).toBe(p1.ast?.body[0]);
    expect(p3.ast?.body[1]).toBe(p1.ast?.body[1]);
  });

  test('strict mode prefix journal preserves exported types, type aliases, diagnostics, shadowing, and boundary edits', () => {
    const manager = createManager();
    const uri = 'file:///strict-journal.luau';
    const baseLines = [
      '--!strict',
      'export type PublicPair = { first: number, second: string }',
      'type AliasNum = number',
      'local prefixErr: AliasNum = "wrong_in_prefix"',
      'local shadowed: number = 10',
      'local function makePair(n: number): PublicPair',
      '  local shadowed: string = "inner"',
      '  return { first = n, second = shadowed }',
      'end',
      'local result = makePair(shadowed)',
    ];
    const v1 = baseLines.join('\n');
    const p1 = assertEquivalentToFresh(manager, uri, 1, v1);
    expect(p1.typeErrors.length).toBe(1);

    const v2 = v1.replace('local result = makePair(shadowed)', 'local result: boolean = makePair(shadowed)');
    const p2 = assertEquivalentToFresh(manager, uri, 2, v2);
    expect(p2.typeErrors.length).toBe(2);
    expect(p2.ast?.body[4]).toBe(p1.ast?.body[4]);

    const v3 = v2.replace('local result: boolean = makePair(shadowed)', 'loca result: boolean = makePair(shadowed)');
    assertEquivalentToFresh(manager, uri, 3, v3);

    const v4 = [
      '--!strict',
      'local maybe: string | nil = nil',
      'if not maybe then',
      '  return',
      'end',
      'local len = maybe',
    ].join('\n');
    assertEquivalentToFresh(manager, uri, 4, v4);
    assertEquivalentToFresh(manager, uri, 5, v4.replace('local len = maybe', 'local len: number = maybe'));
  });
});
