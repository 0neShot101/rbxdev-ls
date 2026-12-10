import type { Chunk, NodeRange } from '@typings/ast';
import type { SourceLineIndex, TokenPosition } from '@typings/parser';

/** Line-start offset index that resolves byte/UTF-16 offsets to 1-based lines and columns on demand. */
export class LineIndex implements SourceLineIndex {
  readonly starts: Int32Array;
  readonly count: number;
  private lastLineIdx = 0;

  constructor(starts: Int32Array) {
    this.starts = starts;
    this.count = starts.length;
  }

  private findLineIndex = (offset: number, moveCursor = true): number => {
    const count = this.count;
    if (offset <= 0 || count <= 1) return 0;

    const starts = this.starts;
    const last = this.lastLineIdx;
    const cur = starts[last] ?? 0;

    if (offset >= cur) {
      const next1 = last + 1;
      if (next1 >= count || offset < (starts[next1] ?? 0)) return last;
      const next2 = last + 2;
      if (next2 >= count || offset < (starts[next2] ?? 0)) {
        if (moveCursor) this.lastLineIdx = next1;
        return next1;
      }
      const next3 = last + 3;
      if (next3 >= count || offset < (starts[next3] ?? 0)) {
        if (moveCursor) this.lastLineIdx = next2;
        return next2;
      }

      let low = next3;
      let high = count - 1;
      while (low <= high) {
        const mid = (low + high) >>> 1;
        if ((starts[mid] ?? 0) <= offset) low = mid + 1;
        else high = mid - 1;
      }
      if (moveCursor) this.lastLineIdx = high;
      return high;
    }

    const prev1 = last - 1;
    if (prev1 >= 0 && offset >= (starts[prev1] ?? 0)) {
      if (moveCursor) this.lastLineIdx = prev1;
      return prev1;
    }

    let low = 0;
    let high = prev1 - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if ((starts[mid] ?? 0) <= offset) low = mid + 1;
      else high = mid - 1;
    }
    const idx = high < 0 ? 0 : high;
    if (moveCursor) this.lastLineIdx = idx;
    return idx;
  };

  /** Resolves a zero-based source offset into a 1-based line number. */
  lineAt = (offset: number, moveCursor = true): number => this.findLineIndex(offset, moveCursor) + 1;
  /** Resolves a zero-based source offset into a full TokenPosition with 1-based line and column. */
  positionAt = (offset: number): TokenPosition => {
    if (offset <= 0 || this.count === 0) return { offset, 'line': 1, 'column': offset <= 0 ? 1 : offset + 1 };
    const lineIdx = this.findLineIndex(offset);
    const lineStart = this.starts[lineIdx] ?? 0;
    return { offset, 'line': lineIdx + 1, 'column': offset - lineStart + 1 };
  };

  /** Resolves the number of line starts at or before `offset`. */
  prefixCountAt = (offset: number): number => this.findLineIndex(offset) + 1;
  /** Builds a LineIndex reusing line starts at or before `fromOffset` followed by `extraStarts`. */
  extendFrom = (fromOffset: number, extraStarts: ReadonlyArray<number>): LineIndex => {
    const keep = this.lineAt(fromOffset);
    if (extraStarts.length === 0 && keep === this.count) return this;
    const next = new Int32Array(keep + extraStarts.length);
    next.set(this.starts.subarray(0, keep), 0);
    for (let i = 0; i < extraStarts.length; i++) next[keep + i] = extraStarts[i] ?? 0;
    return new LineIndex(next);
  };
}

/** Compact TokenPosition storing only the source offset and resolving line/column lazily on access. */
export class SourcePosition implements TokenPosition {
  readonly offset: number;
  private readonly lines: SourceLineIndex;

  constructor(offset: number, lines: SourceLineIndex) {
    this.offset = offset;
    this.lines = lines;
  }

  get line(): number {
    return this.lines.lineAt(this.offset);
  }

  get column(): number {
    return this.lines.positionAt(this.offset).column;
  }
}

/** Compact NodeRange storing start/end offsets and resolving TokenPosition objects lazily via getters. */
export class SourceRange implements NodeRange {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly lines: SourceLineIndex;

  constructor(startOffset: number, endOffset: number, lines: SourceLineIndex) {
    this.startOffset = startOffset;
    this.endOffset = endOffset;
    this.lines = lines;
  }

  get start(): TokenPosition {
    return this.lines.positionAt(this.startOffset);
  }

  get end(): TokenPosition {
    return this.lines.positionAt(this.endOffset);
  }
}

/** Returns the start offset of a NodeRange without materializing a TokenPosition when lazy. */
export const rangeStartOffset = (range: NodeRange): number =>
  range instanceof SourceRange ? range.startOffset : range.start.offset;

/** Returns the end offset of a NodeRange without materializing a TokenPosition when lazy. */
export const rangeEndOffset = (range: NodeRange): number =>
  range instanceof SourceRange ? range.endOffset : range.end.offset;

/** Returns the 1-based start line of a NodeRange without allocating a TokenPosition when lazy. */
export const rangeStartLine = (range: NodeRange): number =>
  range instanceof SourceRange ? range.lines.lineAt(range.startOffset) : range.start.line;

/** Returns the 1-based end line of a NodeRange without allocating a TokenPosition when lazy. */
export const rangeEndLine = (range: NodeRange): number =>
  range instanceof SourceRange ? range.lines.lineAt(range.endOffset, false) : range.end.line;
/** Returns a TokenPosition representing the start of a NodeRange without eager line/column resolution. */
export const rangeStartPosition = (range: NodeRange): TokenPosition =>
  range instanceof SourceRange ? new SourcePosition(range.startOffset, range.lines) : range.start;

/** Returns a TokenPosition representing the end of a NodeRange without eager line/column resolution. */
export const rangeEndPosition = (range: NodeRange): TokenPosition =>
  range instanceof SourceRange ? new SourcePosition(range.endOffset, range.lines) : range.end;

/** Creates a lazy TokenPosition backed by a SourceLineIndex. */
export const createSourcePosition = (offset: number, lines: SourceLineIndex): TokenPosition =>
  new SourcePosition(offset, lines);

/** Creates a lazy NodeRange backed by a SourceLineIndex. */
export const createSourceRange = (startOffset: number, endOffset: number, lines: SourceLineIndex): NodeRange =>
  new SourceRange(startOffset, endOffset, lines);

/** Builds a NodeRange spanning from the start of `from` to the end of `to` without forcing line/column lookup. */
export const spanRanges = (from: NodeRange, to: NodeRange): NodeRange =>
  from instanceof SourceRange && to instanceof SourceRange
    ? new SourceRange(from.startOffset, to.endOffset, from.lines)
    : { 'start': from.start, 'end': to.end };

/** Builds an empty NodeRange at the end of `range` without forcing line/column lookup. */
export const emptyRangeAtEnd = (range: NodeRange): NodeRange =>
  range instanceof SourceRange
    ? new SourceRange(range.endOffset, range.endOffset, range.lines)
    : { 'start': range.end, 'end': range.end };

/** Returns the total line count of a parsed chunk in O(1) when backed by a SourceRange. */
export const chunkLineCount = (chunk: Chunk): number | undefined =>
  chunk.range instanceof SourceRange ? chunk.range.lines.count : undefined;
