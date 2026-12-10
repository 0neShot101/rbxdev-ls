import { FoldingRangeKind } from 'vscode-languageserver';

import { SourceRange, rangeEndLine, rangeStartLine } from '@parser/range';

import type { Chunk, Expression, NodeRange, Statement } from '@typings/ast';
import type { DocumentManager } from '@typings/lsp';
import type { SourceLineIndex } from '@typings/parser';
import type { Connection, FoldingRange, FoldingRangeParams } from 'vscode-languageserver';

const addRange = (ranges: FoldingRange[], startLine: number, endLine: number, kind?: FoldingRangeKind): void => {
  const start = startLine - 1;
  const end = endLine - 1;
  if (end <= start) return;
  if (kind !== undefined) ranges.push({ 'startLine': start, 'endLine': end, 'kind': kind });
  else ranges.push({ 'startLine': start, 'endLine': end });
};

const addNodeRange = (
  ranges: FoldingRange[],
  range: NodeRange,
  lines: SourceLineIndex | undefined,
  kind?: FoldingRangeKind,
): void => {
  if (lines !== undefined && range instanceof SourceRange) {
    const startLine = lines.lineAt(range.startOffset);
    const nextLineStart = lines.starts[startLine];
    if (nextLineStart === undefined || range.endOffset < nextLineStart) return;
    addRange(ranges, startLine, lines.lineAt(range.endOffset, false), kind);
    return;
  }
  addRange(ranges, rangeStartLine(range), rangeEndLine(range), kind);
};

const collectExpressionFolds = (expr: Expression, ranges: FoldingRange[], lines: SourceLineIndex | undefined): void => {
  switch (expr.kind) {
    case 'FunctionExpression':
      addNodeRange(ranges, expr.range, lines);
      for (const stmt of expr.body) collectStatementFolds(stmt, ranges, lines);
      break;

    case 'TableExpression':
      addNodeRange(ranges, expr.range, lines);
      for (const field of expr.fields)
        if (field.kind === 'TableFieldValue' || field.kind === 'TableFieldKey' || field.kind === 'TableFieldIndex')
          collectExpressionFolds(field.value, ranges, lines);
      break;

    case 'CallExpression':
      collectExpressionFolds(expr.callee, ranges, lines);
      for (const arg of expr.args) collectExpressionFolds(arg, ranges, lines);
      break;

    case 'MethodCallExpression':
      collectExpressionFolds(expr.object, ranges, lines);
      for (const arg of expr.args) collectExpressionFolds(arg, ranges, lines);
      break;

    case 'BinaryExpression':
      collectExpressionFolds(expr.left, ranges, lines);
      collectExpressionFolds(expr.right, ranges, lines);
      break;

    case 'UnaryExpression':
      collectExpressionFolds(expr.operand, ranges, lines);
      break;

    case 'IfExpression':
      collectExpressionFolds(expr.condition, ranges, lines);
      collectExpressionFolds(expr.thenExpr, ranges, lines);
      collectExpressionFolds(expr.elseExpr, ranges, lines);
      break;

    case 'ParenthesizedExpression':
      collectExpressionFolds(expr.expression, ranges, lines);
      break;

    case 'IndexExpression':
      collectExpressionFolds(expr.object, ranges, lines);
      collectExpressionFolds(expr.index, ranges, lines);
      break;

    case 'MemberExpression':
      collectExpressionFolds(expr.object, ranges, lines);
      break;

    case 'TypeCastExpression':
      collectExpressionFolds(expr.expression, ranges, lines);
      break;

    case 'InterpolatedString':
      for (const part of expr.parts)
        if (part.kind === 'InterpolatedExpression') collectExpressionFolds(part.expression, ranges, lines);
      break;
  }
};

const collectBodyFolds = (
  body: ReadonlyArray<Statement>,
  ranges: FoldingRange[],
  lines: SourceLineIndex | undefined,
): void => {
  for (const stmt of body) collectStatementFolds(stmt, ranges, lines);
};

const collectStatementFolds = (stmt: Statement, ranges: FoldingRange[], lines: SourceLineIndex | undefined): void => {
  switch (stmt.kind) {
    case 'FunctionDeclaration':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.func.body, ranges, lines);
      break;

    case 'LocalFunction':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.func.body, ranges, lines);
      break;

    case 'IfStatement':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.thenBody, ranges, lines);
      for (const clause of stmt.elseifClauses) collectBodyFolds(clause.body, ranges, lines);
      if (stmt.elseBody !== undefined) collectBodyFolds(stmt.elseBody, ranges, lines);
      break;

    case 'WhileStatement':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.body, ranges, lines);
      break;

    case 'RepeatStatement':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.body, ranges, lines);
      break;

    case 'ForNumeric':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.body, ranges, lines);
      break;

    case 'ForGeneric':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.body, ranges, lines);
      break;

    case 'DoStatement':
      addNodeRange(ranges, stmt.range, lines);
      collectBodyFolds(stmt.body, ranges, lines);
      break;

    case 'LocalDeclaration':
      for (const value of stmt.values) collectExpressionFolds(value, ranges, lines);
      break;

    case 'Assignment':
      for (const value of stmt.values) collectExpressionFolds(value, ranges, lines);
      break;

    case 'ReturnStatement':
      for (const value of stmt.values) collectExpressionFolds(value, ranges, lines);
      break;

    case 'CallStatement':
      collectExpressionFolds(stmt.expression, ranges, lines);
      break;

    case 'ExportStatement':
      collectStatementFolds(stmt.declaration, ranges, lines);
      break;
  }
};

/**
 * Collects foldable regions from the AST (functions, loops, tables, comments).
 * @param chunk - The parsed AST chunk to scan.
 * @returns An array of folding ranges for the document.
 */
export const collectFoldingRanges = (chunk: Chunk): FoldingRange[] => {
  const ranges: FoldingRange[] = [];
  const lines = chunk.range instanceof SourceRange ? chunk.range.lines : undefined;

  for (const comment of chunk.comments) addNodeRange(ranges, comment.range, lines, FoldingRangeKind.Comment);

  collectBodyFolds(chunk.body, ranges, lines);
  return ranges;
};

const foldingCache = new WeakMap<Chunk, FoldingRange[]>();

/** Provides folding ranges for code blocks, tables, and multiline comments. */
export const setupFoldingRangeHandler = (connection: Connection, documentManager: DocumentManager): void =>
  void connection.onFoldingRanges((params: FoldingRangeParams): FoldingRange[] => {
    const document = documentManager.getDocument(params.textDocument.uri);
    if (document === undefined || document.ast === undefined) return [];

    let cached = foldingCache.get(document.ast);
    if (cached === undefined) {
      cached = collectFoldingRanges(document.ast);
      foldingCache.set(document.ast, cached);
    }
    return cached;
  });
