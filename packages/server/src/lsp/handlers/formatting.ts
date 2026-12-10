import { spawn } from 'child_process';

import type { DocumentManager } from '@typings/lsp';
import type {
  Connection,
  DocumentFormattingParams,
  DocumentOnTypeFormattingParams,
  DocumentRangeFormattingParams,
  TextDocuments,
  TextEdit,
} from 'vscode-languageserver';
import type { TextDocument } from 'vscode-languageserver-textdocument';

const checkStyLuaAvailable = (): Promise<boolean> =>
  new Promise(resolve => {
    const process = spawn('stylua', ['--version'], { 'shell': true });

    process.on('error', () => resolve(false));
    process.on('close', code => resolve(code === 0));
  });

const formatWithStyLua = (code: string): Promise<string | undefined> =>
  new Promise(resolve => {
    const process = spawn('stylua', ['--stdin-filepath', 'file.lua', '-'], {
      'shell': true,
      'stdio': ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';

    process.stdout.on('data', (data: Buffer) => void (stdout += data.toString()));

    process.on('error', () => resolve(undefined));
    process.on('close', code => {
      if (code === 0) resolve(stdout);
      else resolve(undefined);
    });

    process.stdin.write(code);
    process.stdin.end();
  });

const formatWithStyLuaRange = (code: string, rangeStart: number, rangeEnd: number): Promise<string | undefined> =>
  new Promise(resolve => {
    const args = [
      '--stdin-filepath',
      'file.lua',
      '--range-start',
      String(rangeStart),
      '--range-end',
      String(rangeEnd),
      '-',
    ];

    const process = spawn('stylua', args, {
      'shell': true,
      'stdio': ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';

    process.stdout.on('data', (data: Buffer) => void (stdout += data.toString()));

    process.on('error', () => resolve(undefined));
    process.on('close', code => {
      if (code === 0) resolve(stdout);
      else resolve(undefined);
    });

    process.stdin.write(code);
    process.stdin.end();
  });

const INDENT_CACHE: string[] = [''];

const getIndent = (level: number): string => {
  const cached = INDENT_CACHE[level];
  if (cached !== undefined) return cached;
  const indentStr = '\t'.repeat(level);
  INDENT_CACHE[level] = indentStr;
  return indentStr;
};

const isWordCharCode = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;

const isWhitespaceCode = (code: number): boolean => code === 32 || code === 9 || (code >= 11 && code <= 13);

const startsWithKeyword = (text: string, keyword: string): boolean =>
  text.startsWith(keyword) &&
  (text.length === keyword.length || isWordCharCode(text.charCodeAt(keyword.length)) === false);

const startsWithConstFunction = (text: string): boolean => {
  if (startsWithKeyword(text, 'const') === false || text.length <= 5) return false;
  let index = 5;
  if (isWhitespaceCode(text.charCodeAt(index)) === false) return false;
  while (index < text.length && isWhitespaceCode(text.charCodeAt(index))) index++;
  return (
    text.startsWith('function', index) &&
    (text.length === index + 8 || isWordCharCode(text.charCodeAt(index + 8)) === false)
  );
};

const classifyLineKeywords = (trimmed: string): number => {
  const first = trimmed.charCodeAt(0);
  switch (first) {
    case 99:
      return startsWithConstFunction(trimmed) ? 1 : 0;
    case 100:
      return startsWithKeyword(trimmed, 'do') ? 1 : 0;
    case 101:
      if (startsWithKeyword(trimmed, 'else') || startsWithKeyword(trimmed, 'elseif')) return 2;
      return startsWithKeyword(trimmed, 'end') ? -1 : 0;
    case 102:
      return startsWithKeyword(trimmed, 'function') || startsWithKeyword(trimmed, 'for') ? 1 : 0;
    case 105:
      return startsWithKeyword(trimmed, 'if') ? 1 : 0;
    case 114:
      return startsWithKeyword(trimmed, 'repeat') ? 1 : 0;
    case 117:
      return startsWithKeyword(trimmed, 'until') ? -1 : 0;
    case 119:
      return startsWithKeyword(trimmed, 'while') ? 1 : 0;
    default:
      return 0;
  }
};

/** Formats Luau code using basic indentation rules as a fallback when StyLua is unavailable. */
export const basicFormat = (code: string): string => {
  const lines = code.split('\n');
  const count = lines.length;
  const result = new Array<string>(count);
  let indent = 0;

  for (let i = 0; i < count; i++) {
    const line = lines[i];
    if (line === undefined) {
      result[i] = '';
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      result[i] = '';
      continue;
    }

    const kind = classifyLineKeywords(trimmed);
    if ((kind < 0 || kind === 2) && indent > 0) indent--;

    result[i] = getIndent(indent) + trimmed;

    if (kind === 1) {
      if (trimmed.includes(' end') === false) indent++;
    } else if (kind === 2) indent++;
  }

  return result.join('\n');
};

let styluaAvailable: boolean | undefined;

/** Handles textDocument/formatting requests using StyLua when available, with a basic fallback. */
export const setupFormattingHandler = (
  connection: Connection,
  documents: TextDocuments<TextDocument>,
  _documentManager: DocumentManager,
): void => {
  connection.onDocumentFormatting(async (params: DocumentFormattingParams): Promise<TextEdit[]> => {
    const document = documents.get(params.textDocument.uri);
    if (document === undefined) return [];

    const originalText = document.getText();

    if (styluaAvailable === undefined) {
      styluaAvailable = await checkStyLuaAvailable();
      if (styluaAvailable) connection.console.log('StyLua found, using for formatting');
      else connection.console.log('StyLua not found, using basic formatter');
    }

    let formattedText: string | undefined;

    if (styluaAvailable) formattedText = await formatWithStyLua(originalText);

    if (formattedText === undefined) formattedText = basicFormat(originalText);

    if (formattedText === originalText) return [];

    const lines = originalText.split('\n');
    const lineCount = lines.length;
    const lastLine = lines[lineCount - 1] ?? '';

    return [
      {
        'range': {
          'start': { 'line': 0, 'character': 0 },
          'end': { 'line': lineCount - 1, 'character': lastLine.length },
        },
        'newText': formattedText,
      },
    ];
  });

  connection.onDocumentRangeFormatting(async (params: DocumentRangeFormattingParams): Promise<TextEdit[]> => {
    const document = documents.get(params.textDocument.uri);
    if (document === undefined) return [];

    const originalText = document.getText();

    if (styluaAvailable === undefined) styluaAvailable = await checkStyLuaAvailable();

    if (styluaAvailable) {
      const lines = originalText.split('\n');
      let byteOffset = 0;
      for (let i = 0; i < params.range.start.line; i++) byteOffset += Buffer.byteLength(lines[i] ?? '', 'utf8') + 1;
      const rangeStart =
        byteOffset +
        Buffer.byteLength((lines[params.range.start.line] ?? '').slice(0, params.range.start.character), 'utf8');

      byteOffset = 0;
      for (let i = 0; i < params.range.end.line; i++) byteOffset += Buffer.byteLength(lines[i] ?? '', 'utf8') + 1;
      const rangeEnd =
        byteOffset +
        Buffer.byteLength((lines[params.range.end.line] ?? '').slice(0, params.range.end.character), 'utf8');

      const formatted = await formatWithStyLuaRange(originalText, rangeStart, rangeEnd);
      if (formatted !== undefined && formatted !== originalText) {
        const lineCount = lines.length;
        const lastLine = lines[lineCount - 1] ?? '';
        return [
          {
            'range': {
              'start': { 'line': 0, 'character': 0 },
              'end': { 'line': lineCount - 1, 'character': lastLine.length },
            },
            'newText': formatted,
          },
        ];
      }
    }

    const lines = originalText.split('\n');
    const startLine = params.range.start.line;
    const endLine = params.range.end.line;
    const rangeLines = lines.slice(startLine, endLine + 1);
    const rangeText = rangeLines.join('\n');
    const formatted = basicFormat(rangeText);

    if (formatted === rangeText) return [];

    return [
      {
        'range': {
          'start': { 'line': startLine, 'character': 0 },
          'end': { 'line': endLine, 'character': (lines[endLine] ?? '').length },
        },
        'newText': formatted,
      },
    ];
  });

  const countBlockBalance = (lines: string[]): number => {
    let balance = 0;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith('--')) continue;
      if (/^(end|until)\b/.test(line)) balance--;
      if (/\b(then|do)\s*(--.*)?$/.test(line)) balance++;
      if (/\brepeat\s*(--.*)?$/.test(line)) balance++;
      if (/\bfunction\s*[^(]*\([^)]*\)\s*(--.*)?$/.test(line)) balance++;
    }
    return balance;
  };

  connection.onDocumentOnTypeFormatting((params: DocumentOnTypeFormattingParams): TextEdit[] => {
    const document = documents.get(params.textDocument.uri);
    if (document === undefined) return [];

    const text = document.getText();
    const lines = text.split('\n');
    const currentLine = params.position.line;
    const previousLine = currentLine - 1;

    if (previousLine < 0) return [];

    const prevLineText = lines[previousLine];
    if (prevLineText === undefined) return [];

    const prevTrimmed = prevLineText.trimEnd();
    const prevIndentMatch = prevLineText.match(/^(\s*)/);
    const prevIndent = prevIndentMatch?.[1] ?? '';
    const indentUnit = params.options.insertSpaces === true ? ' '.repeat(params.options.tabSize) : '\t';

    const blockClosers = /^\s*(end|until|else|elseif)\b/;

    const endOpeners = /\b(then|do)\s*(--.*)?$|function\s*\([^)]*\)\s*(--.*)?$/;
    const untilOpener = /\brepeat\s*(--.*)?$/;
    const indentOnlyOpeners = /\b(else|elseif\b.*\bthen)\s*(--.*)?$/;

    if (endOpeners.test(prevTrimmed) || untilOpener.test(prevTrimmed) || indentOnlyOpeners.test(prevTrimmed)) {
      const edits: TextEdit[] = [
        {
          'range': {
            'start': { 'line': currentLine, 'character': 0 },
            'end': { 'line': currentLine, 'character': params.position.character },
          },
          'newText': prevIndent + indentUnit,
        },
      ];

      if (indentOnlyOpeners.test(prevTrimmed) === false) {
        const balance = countBlockBalance(lines);
        if (balance > 0) {
          const closer = untilOpener.test(prevTrimmed) ? 'until' : 'end';
          edits.push({
            'range': {
              'start': { 'line': currentLine, 'character': params.position.character },
              'end': { 'line': currentLine, 'character': params.position.character },
            },
            'newText': `\n${prevIndent}${closer}`,
          });
        }
      }

      return edits;
    }

    const currentLineText = lines[currentLine];
    if (currentLineText !== undefined && blockClosers.test(currentLineText)) {
      const dedented =
        prevIndent.length >= indentUnit.length ? prevIndent.slice(0, prevIndent.length - indentUnit.length) : '';
      return [
        {
          'range': {
            'start': { 'line': currentLine, 'character': 0 },
            'end': { 'line': currentLine, 'character': params.position.character },
          },
          'newText': dedented,
        },
      ];
    }

    return [];
  });
};
