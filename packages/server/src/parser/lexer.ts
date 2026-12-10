import { LineIndex, SourceRange } from '@parser/range';
import { Keywords, createPosition, createToken } from '@parser/tokens';
import { TokenKind } from '@typings/parser';

import type { Comment } from '@typings/ast';
import type {
  FlatTokenStream,
  LexedSource,
  Lexer,
  LexerState,
  SourceLineIndex,
  Token,
  TokenKindValue,
  TokenPosition,
  TrailingTriviaResult,
} from '@typings/parser';

const INVALID_TOKEN_KIND = 255;
const NUL = 0;
const TAB = 9;
const LF = 10;
const CR = 13;
const SPACE = 32;
const DOUBLE_QUOTE = 34;
const HASH = 35;
const PERCENT = 37;
const AMPERSAND = 38;
const SINGLE_QUOTE = 39;
const LEFT_PAREN = 40;
const RIGHT_PAREN = 41;
const STAR = 42;
const PLUS = 43;
const COMMA = 44;
const DASH = 45;
const DOT = 46;
const SLASH = 47;
const ZERO = 48;
const ONE = 49;
const NINE = 57;
const COLON = 58;
const SEMICOLON = 59;
const LESS = 60;
const EQUALS = 61;
const GREATER = 62;
const QUESTION = 63;
const UPPER_B = 66;
const UPPER_E = 69;
const UPPER_X = 88;
const LEFT_BRACKET = 91;
const BACKSLASH = 92;
const RIGHT_BRACKET = 93;
const CARET = 94;
const UNDERSCORE = 95;
const BACKTICK = 96;
const LOWER_B = 98;
const LOWER_E = 101;
const LOWER_X = 120;
const LEFT_BRACE = 123;
const PIPE = 124;
const RIGHT_BRACE = 125;
const TILDE = 126;

const FLAG_HEX = 1;
const FLAG_IDENT_START = 2;
const FLAG_IDENT_PART = 4;

const CHAR_FLAGS = new Uint8Array(128);
for (let code = 0; code < 128; code++) {
  let flags = 0;
  if (code >= ZERO && code <= NINE) flags |= FLAG_HEX | FLAG_IDENT_PART;
  if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === UNDERSCORE)
    flags |= FLAG_IDENT_START | FLAG_IDENT_PART;
  if ((code >= 97 && code <= 102) || (code >= 65 && code <= 70)) flags |= FLAG_HEX;
  CHAR_FLAGS[code] = flags;
}

const SIMPLE_PUNCT = new Array<{ readonly kind: TokenKindValue; readonly value: string } | undefined>(128);
SIMPLE_PUNCT[HASH] = { 'kind': TokenKind.Hash, 'value': '#' };
SIMPLE_PUNCT[QUESTION] = { 'kind': TokenKind.Question, 'value': '?' };
SIMPLE_PUNCT[AMPERSAND] = { 'kind': TokenKind.Ampersand, 'value': '&' };
SIMPLE_PUNCT[PIPE] = { 'kind': TokenKind.Pipe, 'value': '|' };
SIMPLE_PUNCT[LEFT_PAREN] = { 'kind': TokenKind.LeftParen, 'value': '(' };
SIMPLE_PUNCT[RIGHT_PAREN] = { 'kind': TokenKind.RightParen, 'value': ')' };
SIMPLE_PUNCT[RIGHT_BRACKET] = { 'kind': TokenKind.RightBracket, 'value': ']' };
SIMPLE_PUNCT[LEFT_BRACE] = { 'kind': TokenKind.LeftBrace, 'value': '{' };
SIMPLE_PUNCT[RIGHT_BRACE] = { 'kind': TokenKind.RightBrace, 'value': '}' };
SIMPLE_PUNCT[COMMA] = { 'kind': TokenKind.Comma, 'value': ',' };
SIMPLE_PUNCT[SEMICOLON] = { 'kind': TokenKind.Semicolon, 'value': ';' };

const SIMPLE_PUNCT_KIND = new Uint8Array(128).fill(INVALID_TOKEN_KIND);
SIMPLE_PUNCT_KIND[HASH] = TokenKind.Hash;
SIMPLE_PUNCT_KIND[QUESTION] = TokenKind.Question;
SIMPLE_PUNCT_KIND[AMPERSAND] = TokenKind.Ampersand;
SIMPLE_PUNCT_KIND[PIPE] = TokenKind.Pipe;
SIMPLE_PUNCT_KIND[LEFT_PAREN] = TokenKind.LeftParen;
SIMPLE_PUNCT_KIND[RIGHT_PAREN] = TokenKind.RightParen;
SIMPLE_PUNCT_KIND[RIGHT_BRACKET] = TokenKind.RightBracket;
SIMPLE_PUNCT_KIND[LEFT_BRACE] = TokenKind.LeftBrace;
SIMPLE_PUNCT_KIND[RIGHT_BRACE] = TokenKind.RightBrace;
SIMPLE_PUNCT_KIND[COMMA] = TokenKind.Comma;
SIMPLE_PUNCT_KIND[SEMICOLON] = TokenKind.Semicolon;

const DISPATCH_OTHER = 0;
const DISPATCH_WS = 1;
const DISPATCH_LF = 2;
const DISPATCH_IDENT = 3;
const DISPATCH_DIGIT = 4;
const DISPATCH_QUOTE = 5;
const DISPATCH_PUNCT = 6;

const CHAR_DISPATCH = new Uint8Array(128);
for (let code = 0; code < 128; code++)
  if (code === SPACE || code === TAB || code === CR) CHAR_DISPATCH[code] = DISPATCH_WS;
  else if (code === LF) CHAR_DISPATCH[code] = DISPATCH_LF;
  else if (((CHAR_FLAGS[code] ?? 0) & FLAG_IDENT_START) !== 0) CHAR_DISPATCH[code] = DISPATCH_IDENT;
  else if (code >= ZERO && code <= NINE) CHAR_DISPATCH[code] = DISPATCH_DIGIT;
  else if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) CHAR_DISPATCH[code] = DISPATCH_QUOTE;
  else if ((SIMPLE_PUNCT_KIND[code] ?? INVALID_TOKEN_KIND) !== INVALID_TOKEN_KIND) CHAR_DISPATCH[code] = DISPATCH_PUNCT;
const matchKeyword = (source: string, start: number, len: number): TokenKindValue => {
  const c0 = source.charCodeAt(start);
  switch (len) {
    case 2:
      if (c0 === 100 && source.charCodeAt(start + 1) === 111) return TokenKind.Do;
      if (c0 === 105) {
        const c1 = source.charCodeAt(start + 1);
        if (c1 === 102) return TokenKind.If;
        if (c1 === 110) return TokenKind.In;
      } else if (c0 === 111 && source.charCodeAt(start + 1) === 114) return TokenKind.Or;
      return TokenKind.Identifier;
    case 3:
      switch (c0) {
        case 97:
          if (source.charCodeAt(start + 1) === 110 && source.charCodeAt(start + 2) === 100) return TokenKind.And;
          break;
        case 101:
          if (source.charCodeAt(start + 1) === 110 && source.charCodeAt(start + 2) === 100) return TokenKind.End;
          break;
        case 102:
          if (source.charCodeAt(start + 1) === 111 && source.charCodeAt(start + 2) === 114) return TokenKind.For;
          break;
        case 110:
          if (source.charCodeAt(start + 1) === 105 && source.charCodeAt(start + 2) === 108) return TokenKind.Nil;
          if (source.charCodeAt(start + 1) === 111 && source.charCodeAt(start + 2) === 116) return TokenKind.Not;
          break;
      }
      return TokenKind.Identifier;
    case 4:
      switch (c0) {
        case 101:
          if (
            source.charCodeAt(start + 1) === 108 &&
            source.charCodeAt(start + 2) === 115 &&
            source.charCodeAt(start + 3) === 101
          )
            return TokenKind.Else;
          break;
        case 116: {
          const c1 = source.charCodeAt(start + 1);
          if (c1 === 104 && source.charCodeAt(start + 2) === 101 && source.charCodeAt(start + 3) === 110)
            return TokenKind.Then;
          if (c1 === 114 && source.charCodeAt(start + 2) === 117 && source.charCodeAt(start + 3) === 101)
            return TokenKind.True;
          if (c1 === 121 && source.charCodeAt(start + 2) === 112 && source.charCodeAt(start + 3) === 101)
            return TokenKind.Type;
          break;
        }
      }
      return TokenKind.Identifier;
    case 5:
      switch (c0) {
        case 98:
          if (
            source.charCodeAt(start + 1) === 114 &&
            source.charCodeAt(start + 2) === 101 &&
            source.charCodeAt(start + 3) === 97 &&
            source.charCodeAt(start + 4) === 107
          )
            return TokenKind.Break;
          break;
        case 102:
          if (
            source.charCodeAt(start + 1) === 97 &&
            source.charCodeAt(start + 2) === 108 &&
            source.charCodeAt(start + 3) === 115 &&
            source.charCodeAt(start + 4) === 101
          )
            return TokenKind.False;
          break;
        case 108:
          if (
            source.charCodeAt(start + 1) === 111 &&
            source.charCodeAt(start + 2) === 99 &&
            source.charCodeAt(start + 3) === 97 &&
            source.charCodeAt(start + 4) === 108
          )
            return TokenKind.Local;
          break;
        case 117:
          if (
            source.charCodeAt(start + 1) === 110 &&
            source.charCodeAt(start + 2) === 116 &&
            source.charCodeAt(start + 3) === 105 &&
            source.charCodeAt(start + 4) === 108
          )
            return TokenKind.Until;
          break;
        case 119:
          if (
            source.charCodeAt(start + 1) === 104 &&
            source.charCodeAt(start + 2) === 105 &&
            source.charCodeAt(start + 3) === 108 &&
            source.charCodeAt(start + 4) === 101
          )
            return TokenKind.While;
          break;
      }
      return TokenKind.Identifier;
    case 6:
      switch (c0) {
        case 101:
          if (
            source.charCodeAt(start + 1) === 108 &&
            source.charCodeAt(start + 2) === 115 &&
            source.charCodeAt(start + 3) === 101 &&
            source.charCodeAt(start + 4) === 105 &&
            source.charCodeAt(start + 5) === 102
          )
            return TokenKind.Elseif;
          if (
            source.charCodeAt(start + 1) === 120 &&
            source.charCodeAt(start + 2) === 112 &&
            source.charCodeAt(start + 3) === 111 &&
            source.charCodeAt(start + 4) === 114 &&
            source.charCodeAt(start + 5) === 116
          )
            return TokenKind.Export;
          break;
        case 114:
          if (
            source.charCodeAt(start + 1) === 101 &&
            source.charCodeAt(start + 2) === 112 &&
            source.charCodeAt(start + 3) === 101 &&
            source.charCodeAt(start + 4) === 97 &&
            source.charCodeAt(start + 5) === 116
          )
            return TokenKind.Repeat;
          if (
            source.charCodeAt(start + 1) === 101 &&
            source.charCodeAt(start + 2) === 116 &&
            source.charCodeAt(start + 3) === 117 &&
            source.charCodeAt(start + 4) === 114 &&
            source.charCodeAt(start + 5) === 110
          )
            return TokenKind.Return;
          break;
        case 116:
          if (
            source.charCodeAt(start + 1) === 121 &&
            source.charCodeAt(start + 2) === 112 &&
            source.charCodeAt(start + 3) === 101 &&
            source.charCodeAt(start + 4) === 111 &&
            source.charCodeAt(start + 5) === 102
          )
            return TokenKind.Typeof;
          break;
      }
      return TokenKind.Identifier;
    case 8:
      if (
        c0 === 99 &&
        source.charCodeAt(start + 1) === 111 &&
        source.charCodeAt(start + 2) === 110 &&
        source.charCodeAt(start + 3) === 116 &&
        source.charCodeAt(start + 4) === 105 &&
        source.charCodeAt(start + 5) === 110 &&
        source.charCodeAt(start + 6) === 117 &&
        source.charCodeAt(start + 7) === 101
      )
        return TokenKind.Continue;
      if (
        c0 === 102 &&
        source.charCodeAt(start + 1) === 117 &&
        source.charCodeAt(start + 2) === 110 &&
        source.charCodeAt(start + 3) === 99 &&
        source.charCodeAt(start + 4) === 116 &&
        source.charCodeAt(start + 5) === 105 &&
        source.charCodeAt(start + 6) === 111 &&
        source.charCodeAt(start + 7) === 110
      )
        return TokenKind.Function;
      return TokenKind.Identifier;
    default:
      return TokenKind.Identifier;
  }
};
const isDigitCode = (code: number): boolean => code >= ZERO && code <= NINE;

const isHexDigitCode = (code: number): boolean => code < 128 && ((CHAR_FLAGS[code] ?? 0) & FLAG_HEX) !== 0;

/** ASCII letter or underscore, by UTF-16 code unit; `NaN` past the end of the source is never a match. */
const isIdentifierStart = (code: number): boolean => code < 128 && ((CHAR_FLAGS[code] ?? 0) & FLAG_IDENT_START) !== 0;

const isIdentifierPart = (code: number): boolean => code < 128 && ((CHAR_FLAGS[code] ?? 0) & FLAG_IDENT_PART) !== 0;
const advance = (state: LexerState): void => {
  if (state.source.charCodeAt(state.offset) === LF) {
    state.line++;
    state.column = 1;
  } else state.column++;
  state.offset++;
};

const currentPosition = (state: LexerState): TokenPosition => {
  if (state.position.offset !== state.offset) state.position = createPosition(state.offset, state.line, state.column);
  return state.position;
};

/** Emits a fixed-text token that cannot contain a newline. */
const emit = (state: LexerState, kind: TokenKindValue, value: string): Token => {
  const start = currentPosition(state);
  state.offset += value.length;
  state.column += value.length;
  return createToken(kind, value, start, currentPosition(state));
};

const scanWhitespace = (state: LexerState): Token => {
  const start = currentPosition(state);
  const { source } = state;
  const len = source.length;
  const startOffset = state.offset;
  let offset = startOffset + 1;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    if (code !== SPACE && code !== TAB && code !== CR) break;
    offset++;
  }

  state.column += offset - startOffset;
  state.offset = offset;
  return createToken(TokenKind.Whitespace, source.slice(startOffset, offset), start, currentPosition(state));
};
const scanNewline = (state: LexerState): Token => {
  const start = currentPosition(state);
  advance(state);
  return createToken(TokenKind.Newline, '\n', start, currentPosition(state));
};

const scanSingleLineComment = (state: LexerState): Token => {
  const start = currentPosition(state);
  const { source } = state;
  const startOffset = state.offset;
  let end = startOffset + 2;
  while (end < source.length && source.charCodeAt(end) !== LF && source.charCodeAt(end) !== NUL) end++;

  state.column += end - startOffset;
  state.offset = end;
  return createToken(TokenKind.Comment, source.slice(startOffset, end), start, currentPosition(state));
};

const countLongBracketLevelAt = (source: string, openOffset: number): number => {
  const len = source.length;
  let offset = openOffset + 1;

  while (offset < len && source.charCodeAt(offset) === EQUALS) offset++;

  return offset < len && source.charCodeAt(offset) === LEFT_BRACKET ? offset - openOffset - 1 : -1;
};

const scanLongBracketContent = (state: LexerState, level: number): string => {
  const { source } = state;
  const len = source.length;
  const startOffset = state.offset;
  let offset = startOffset + level + 2;
  let line = state.line;
  let column = state.column + level + 2;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    if (code === NUL) break;
    if (code === RIGHT_BRACKET && offset + level + 1 < len) {
      let matched = true;
      for (let i = 1; i <= level; i++)
        if (source.charCodeAt(offset + i) !== EQUALS) {
          matched = false;
          break;
        }
      if (matched && source.charCodeAt(offset + level + 1) === RIGHT_BRACKET) {
        offset += level + 2;
        column += level + 2;
        state.offset = offset;
        state.line = line;
        state.column = column;
        return source.slice(startOffset, offset);
      }
    }
    if (code === LF) {
      line++;
      column = 1;
    } else column++;
    offset++;
  }

  state.offset = offset;
  state.line = line;
  state.column = column;
  return source.slice(startOffset, offset);
};

const scanMultiLineComment = (state: LexerState, level: number): Token => {
  const start = currentPosition(state);
  const commentStart = state.offset;

  state.offset += 2;
  state.column += 2;

  scanLongBracketContent(state, level);

  return createToken(TokenKind.Comment, state.source.slice(commentStart, state.offset), start, currentPosition(state));
};

const scanComment = (state: LexerState): Token => {
  if (state.source.charCodeAt(state.offset + 2) === LEFT_BRACKET) {
    const level = countLongBracketLevelAt(state.source, state.offset + 2);
    if (level >= 0) return scanMultiLineComment(state, level);
  }

  return scanSingleLineComment(state);
};
const scanNumber = (state: LexerState): Token => {
  const start = currentPosition(state);
  const { source } = state;
  const len = source.length;
  const startOffset = state.offset;
  let offset = startOffset;
  const first = source.charCodeAt(offset);

  if (first === DOT) {
    offset++;
    while (offset < len) {
      const code = source.charCodeAt(offset);
      if (isDigitCode(code) === false && code !== UNDERSCORE) break;
      offset++;
    }
    if (offset < len) {
      const exp = source.charCodeAt(offset);
      if (exp === LOWER_E || exp === UPPER_E) {
        offset++;
        if (offset < len) {
          const sign = source.charCodeAt(offset);
          if (sign === PLUS || sign === DASH) offset++;
        }
        while (offset < len) {
          const code = source.charCodeAt(offset);
          if (isDigitCode(code) === false && code !== UNDERSCORE) break;
          offset++;
        }
      }
    }
  } else if (
    first === ZERO &&
    (source.charCodeAt(offset + 1) === LOWER_X || source.charCodeAt(offset + 1) === UPPER_X)
  ) {
    offset += 2;
    while (offset < len) {
      const code = source.charCodeAt(offset);
      if (isHexDigitCode(code) === false && code !== UNDERSCORE) break;
      offset++;
    }
  } else if (
    first === ZERO &&
    (source.charCodeAt(offset + 1) === LOWER_B || source.charCodeAt(offset + 1) === UPPER_B)
  ) {
    offset += 2;
    while (offset < len) {
      const code = source.charCodeAt(offset);
      if (code !== ZERO && code !== ONE && code !== UNDERSCORE) break;
      offset++;
    }
  } else {
    while (offset < len) {
      const code = source.charCodeAt(offset);
      if (isDigitCode(code) === false && code !== UNDERSCORE) break;
      offset++;
    }
    if (offset + 1 < len && source.charCodeAt(offset) === DOT && isDigitCode(source.charCodeAt(offset + 1))) {
      offset++;
      while (offset < len) {
        const code = source.charCodeAt(offset);
        if (isDigitCode(code) === false && code !== UNDERSCORE) break;
        offset++;
      }
    }
    if (offset < len) {
      const exp = source.charCodeAt(offset);
      if (exp === LOWER_E || exp === UPPER_E) {
        offset++;
        if (offset < len) {
          const sign = source.charCodeAt(offset);
          if (sign === PLUS || sign === DASH) offset++;
        }
        while (offset < len) {
          const code = source.charCodeAt(offset);
          if (isDigitCode(code) === false && code !== UNDERSCORE) break;
          offset++;
        }
      }
    }
  }

  state.column += offset - startOffset;
  state.offset = offset;
  return createToken(TokenKind.Number, source.slice(startOffset, offset), start, currentPosition(state));
};
const scanString = (state: LexerState, quote: number): Token => {
  const start = currentPosition(state);
  const { source } = state;
  const len = source.length;
  const startOffset = state.offset;
  let offset = startOffset + 1;
  let line = state.line;
  let column = state.column + 1;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    if (code === quote || code === LF || code === NUL) break;
    if (code === BACKSLASH) {
      offset++;
      column++;
      if (offset < len) {
        const escaped = source.charCodeAt(offset);
        if (escaped !== NUL) {
          if (escaped === LF) {
            line++;
            column = 1;
          } else column++;
          offset++;
        }
      }
    } else {
      offset++;
      column++;
    }
  }

  if (offset < len && source.charCodeAt(offset) === quote) {
    offset++;
    column++;
  }

  state.offset = offset;
  state.line = line;
  state.column = column;
  return createToken(TokenKind.String, source.slice(startOffset, offset), start, currentPosition(state));
};

const scanLongString = (state: LexerState, level: number): Token => {
  const start = currentPosition(state);
  const content = scanLongBracketContent(state, level);
  return createToken(TokenKind.String, content, start, currentPosition(state));
};

const scanInterpolatedString = (state: LexerState): Token => {
  const start = currentPosition(state);
  const { source } = state;
  const len = source.length;
  const startOffset = state.offset;
  let offset = startOffset + 1;
  let line = state.line;
  let column = state.column + 1;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    if (code === NUL || code === BACKTICK) break;
    if (code === BACKSLASH) {
      offset++;
      column++;
      if (offset < len) {
        const escaped = source.charCodeAt(offset);
        if (escaped !== NUL) {
          if (escaped === LF) {
            line++;
            column = 1;
          } else column++;
          offset++;
        }
      }
    } else if (code === LEFT_BRACE) {
      offset++;
      column++;
      let braceDepth = 1;
      while (offset < len && braceDepth > 0) {
        const inner = source.charCodeAt(offset);
        if (inner === NUL) break;
        if (inner === LEFT_BRACE) braceDepth++;
        else if (inner === RIGHT_BRACE) {
          braceDepth--;
          if (braceDepth === 0) break;
        }
        if (inner === LF) {
          line++;
          column = 1;
        } else column++;
        offset++;
      }
      if (offset < len && source.charCodeAt(offset) === RIGHT_BRACE) {
        offset++;
        column++;
      }
    } else {
      if (code === LF) {
        line++;
        column = 1;
      } else column++;
      offset++;
    }
  }

  if (offset < len && source.charCodeAt(offset) === BACKTICK) {
    offset++;
    column++;
  }

  state.offset = offset;
  state.line = line;
  state.column = column;
  return createToken(TokenKind.InterpolatedString, source.slice(startOffset, offset), start, currentPosition(state));
};
const scanIdentifierOrKeyword = (state: LexerState): Token => {
  const start = currentPosition(state);
  const { source } = state;
  const startOffset = state.offset;
  let end = startOffset + 1;
  while (isIdentifierPart(source.charCodeAt(end))) end++;

  state.column += end - startOffset;
  state.offset = end;
  const value = source.slice(startOffset, end);
  const valueLen = end - startOffset;
  /** Every keyword is two to eight characters long, so 1-char and longer identifiers skip the lookup. */
  const keyword = valueLen >= 2 && valueLen <= 8 ? Keywords.get(value) : undefined;
  return createToken(keyword ?? TokenKind.Identifier, value, start, currentPosition(state));
};

const scanPunctuation = (state: LexerState, code: number): Token => {
  const { source, offset } = state;
  const next = source.charCodeAt(offset + 1);

  switch (code) {
    case DOT:
      if (isDigitCode(next)) return scanNumber(state);
      if (next !== DOT) return emit(state, TokenKind.Dot, '.');
      if (source.charCodeAt(offset + 2) === DOT) return emit(state, TokenKind.Vararg, '...');
      if (source.charCodeAt(offset + 2) === EQUALS) return emit(state, TokenKind.ConcatAssign, '..=');
      return emit(state, TokenKind.Concat, '..');
    case EQUALS:
      return next === EQUALS ? emit(state, TokenKind.Equal, '==') : emit(state, TokenKind.Assign, '=');
    case TILDE:
      return next === EQUALS ? emit(state, TokenKind.NotEqual, '~=') : emit(state, TokenKind.Error, '~');
    case LESS:
      return next === EQUALS ? emit(state, TokenKind.LessEqual, '<=') : emit(state, TokenKind.Less, '<');
    case GREATER:
      return next === EQUALS ? emit(state, TokenKind.GreaterEqual, '>=') : emit(state, TokenKind.Greater, '>');
    case COLON:
      return next === COLON ? emit(state, TokenKind.DoubleColon, '::') : emit(state, TokenKind.Colon, ':');
    case DASH:
      if (next === GREATER) return emit(state, TokenKind.Arrow, '->');
      return next === EQUALS ? emit(state, TokenKind.MinusAssign, '-=') : emit(state, TokenKind.Minus, '-');
    case SLASH:
      if (next === EQUALS) return emit(state, TokenKind.SlashAssign, '/=');
      if (next !== SLASH) return emit(state, TokenKind.Slash, '/');
      return source.charCodeAt(offset + 2) === EQUALS
        ? emit(state, TokenKind.DoubleSlashAssign, '//=')
        : emit(state, TokenKind.DoubleSlash, '//');
    case PLUS:
      return next === EQUALS ? emit(state, TokenKind.PlusAssign, '+=') : emit(state, TokenKind.Plus, '+');
    case STAR:
      return next === EQUALS ? emit(state, TokenKind.StarAssign, '*=') : emit(state, TokenKind.Star, '*');
    case PERCENT:
      return next === EQUALS ? emit(state, TokenKind.PercentAssign, '%=') : emit(state, TokenKind.Percent, '%');
    case CARET:
      return next === EQUALS ? emit(state, TokenKind.CaretAssign, '^=') : emit(state, TokenKind.Caret, '^');
    case HASH:
      return emit(state, TokenKind.Hash, '#');
    case QUESTION:
      return emit(state, TokenKind.Question, '?');
    case AMPERSAND:
      return emit(state, TokenKind.Ampersand, '&');
    case PIPE:
      return emit(state, TokenKind.Pipe, '|');
    case LEFT_PAREN:
      return emit(state, TokenKind.LeftParen, '(');
    case RIGHT_PAREN:
      return emit(state, TokenKind.RightParen, ')');
    case LEFT_BRACKET:
      return emit(state, TokenKind.LeftBracket, '[');
    case RIGHT_BRACKET:
      return emit(state, TokenKind.RightBracket, ']');
    case LEFT_BRACE:
      return emit(state, TokenKind.LeftBrace, '{');
    case RIGHT_BRACE:
      return emit(state, TokenKind.RightBrace, '}');
    case COMMA:
      return emit(state, TokenKind.Comma, ',');
    case SEMICOLON:
      return emit(state, TokenKind.Semicolon, ';');
    default:
      return emit(state, TokenKind.Error, source[offset] ?? '\0');
  }
};

const scanNonTriviaToken = (state: LexerState, code: number): Token => {
  if (isIdentifierStart(code)) return scanIdentifierOrKeyword(state);
  if (code === DASH && state.source.charCodeAt(state.offset + 1) === DASH) return scanComment(state);
  if (code >= ZERO && code <= NINE) return scanNumber(state);
  if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) return scanString(state, code);

  if (code === LEFT_BRACKET) {
    const level = countLongBracketLevelAt(state.source, state.offset);
    if (level >= 0) return scanLongString(state, level);
  }

  if (code === BACKTICK) return scanInterpolatedString(state);
  return scanPunctuation(state, code);
};

const scanToken = (state: LexerState): Token => {
  const code = state.source.charCodeAt(state.offset);
  if (code === SPACE || code === TAB || code === CR) return scanWhitespace(state);
  if (code === LF) return scanNewline(state);
  return scanNonTriviaToken(state, code);
};

const createState = (source: string): LexerState => ({
  source,
  'offset': 0,
  'line': 1,
  'column': 1,
  'position': createPosition(0, 1, 1),
});

const endOfFile = (state: LexerState): Token =>
  createToken(TokenKind.EOF, '', currentPosition(state), currentPosition(state));

/**
 * Lexes source code for the parser: whitespace and newlines advance the cursor without becoming tokens, and comments
 * are collected separately from the significant token stream, which ends with an EOF token.
 */
export const lex = (source: string): LexedSource => {
  const state = createState(source);
  const tokens: Token[] = [];
  const comments: Token[] = [];
  const len = source.length;
  let offset = 0;
  let line = 1;
  let column = 1;
  let pos = state.position;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    if (code === SPACE || code === TAB || code === CR) {
      const startOffset = offset;
      offset++;
      while (offset < len) {
        const next = source.charCodeAt(offset);
        if (next !== SPACE && next !== TAB && next !== CR) break;
        offset++;
      }
      column += offset - startOffset;
      continue;
    }
    if (code === LF) {
      offset++;
      line++;
      column = 1;
      continue;
    }

    const flags = code < 128 ? (CHAR_FLAGS[code] ?? 0) : 0;
    if ((flags & FLAG_IDENT_START) !== 0) {
      const startPos = pos.offset === offset ? pos : { offset, line, column };
      const startOffset = offset;
      offset++;
      while (offset < len) {
        const next = source.charCodeAt(offset);
        if (next >= 128 || ((CHAR_FLAGS[next] ?? 0) & FLAG_IDENT_PART) === 0) break;
        offset++;
      }
      column += offset - startOffset;
      const endPos = { offset, line, column };
      pos = endPos;
      const value = source.slice(startOffset, offset);
      const valueLen = offset - startOffset;
      const keyword = valueLen >= 2 && valueLen <= 8 ? Keywords.get(value) : undefined;
      tokens.push({ 'kind': keyword ?? TokenKind.Identifier, value, 'start': startPos, 'end': endPos });
      continue;
    }

    const simple = code < 128 ? SIMPLE_PUNCT[code] : undefined;
    if (simple !== undefined) {
      const startPos = pos.offset === offset ? pos : { offset, line, column };
      offset++;
      column++;
      const endPos = { offset, line, column };
      pos = endPos;
      tokens.push({ 'kind': simple.kind, 'value': simple.value, 'start': startPos, 'end': endPos });
      continue;
    }

    state.offset = offset;
    state.line = line;
    state.column = column;
    state.position = pos;
    const token = scanNonTriviaToken(state, code);
    offset = state.offset;
    line = state.line;
    column = state.column;
    pos = state.position;
    if (token.kind === TokenKind.Comment) comments.push(token);
    else tokens.push(token);
  }

  const eofPos = pos.offset === offset ? pos : { offset, line, column };
  tokens.push({ 'kind': TokenKind.EOF, 'value': '', 'start': eofPos, 'end': eofPos });
  return { tokens, comments };
};
/** Creates a new Lexer instance for tokenizing Luau source code. */
export const createLexer = (source: string): Lexer => {
  const state = createState(source);

  const tokens = (): Token[] => {
    const collected: Token[] = [];
    while (state.offset < source.length) collected.push(scanToken(state));
    collected.push(endOfFile(state));
    return collected;
  };

  return {
    source,
    tokens,
  };
};

/** Tokenizes source code directly into an array of tokens. */
export const tokenize = (source: string): Token[] => createLexer(source).tokens();

/** Tokenizes source code and filters out trivia tokens (whitespace, newlines, comments). */
export const tokenizeWithoutTrivia = (source: string): Token[] => lex(source).tokens;

let scratchTokens = new Int32Array(16384 * 3);
let scratchLineStarts = new Int32Array(4096);

const growTokens = (needed: number) => {
  let capacity = scratchTokens.length;
  while (capacity < needed) capacity *= 2;
  const grown = new Int32Array(capacity);
  grown.set(scratchTokens);
  scratchTokens = grown;
  return grown;
};

const growLineStarts = (needed: number) => {
  let capacity = scratchLineStarts.length;
  while (capacity < needed) capacity *= 2;
  const grown = new Int32Array(capacity);
  grown.set(scratchLineStarts);
  scratchLineStarts = grown;
  return grown;
};

/**
 * Lexes source code into a reusable flat Int32Array token buffer (kind, startOffset, endOffset triples),
 * a line-start offset index, and materialized Comment nodes. The returned `tokens` view shares module-level
 * scratch storage and is valid until the next `lexFlat` invocation.
 */
export const lexFlat = (source: string, fromOffset = 0, prevLines?: SourceLineIndex): FlatTokenStream => {
  const len = source.length;
  let tokens = scratchTokens;
  let tokenLimit = tokens.length - 3;
  let lineStarts = scratchLineStarts;
  let lineCount = 1;
  let offset = 0;

  if (fromOffset > 0 && prevLines !== undefined) {
    const keep = prevLines.prefixCountAt(fromOffset);
    if (keep + 64 > lineStarts.length) lineStarts = growLineStarts(keep + 64);
    lineStarts.set(prevLines.starts.subarray(0, keep), 0);
    lineCount = keep;
    offset = fromOffset;
  } else lineStarts[0] = 0;

  let tokenIndex = 0;

  const commentStarts: number[] = [];
  const commentEnds: number[] = [];
  const commentIsBlock: boolean[] = [];
  let hasDocComments = false;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    const dispatch = code < 128 ? (CHAR_DISPATCH[code] ?? DISPATCH_OTHER) : DISPATCH_OTHER;

    if (dispatch === DISPATCH_WS) {
      offset++;
      while (offset < len) {
        const next = source.charCodeAt(offset);
        if (next !== SPACE && next !== TAB && next !== CR) break;
        offset++;
      }
      continue;
    }
    if (dispatch === DISPATCH_LF) {
      offset++;
      if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
      lineStarts[lineCount++] = offset;
      continue;
    }
    if (dispatch === DISPATCH_IDENT) {
      const startOffset = offset;
      offset++;
      while (offset < len) {
        const next = source.charCodeAt(offset);
        if (next >= 128 || ((CHAR_FLAGS[next] ?? 0) & FLAG_IDENT_PART) === 0) break;
        offset++;
      }
      const identLen = offset - startOffset;
      const kind = identLen >= 2 && identLen <= 8 ? matchKeyword(source, startOffset, identLen) : TokenKind.Identifier;
      if (tokenIndex > tokenLimit) {
        tokens = growTokens(tokenIndex + 3);
        tokenLimit = tokens.length - 3;
      }
      tokens[tokenIndex++] = kind;
      tokens[tokenIndex++] = startOffset;
      tokens[tokenIndex++] = offset;
      continue;
    }
    if (dispatch === DISPATCH_PUNCT) {
      if (tokenIndex > tokenLimit) {
        tokens = growTokens(tokenIndex + 3);
        tokenLimit = tokens.length - 3;
      }
      tokens[tokenIndex++] = SIMPLE_PUNCT_KIND[code] ?? INVALID_TOKEN_KIND;
      tokens[tokenIndex++] = offset;
      offset++;
      tokens[tokenIndex++] = offset;
      continue;
    }

    const startOffset = offset;
    let kind: TokenKindValue;
    if (code === DASH && source.charCodeAt(offset + 1) === DASH) {
      let isBlock = false;
      if (source.charCodeAt(offset + 2) === LEFT_BRACKET) {
        const level = countLongBracketLevelAt(source, offset + 2);
        if (level >= 0) {
          isBlock = true;
          offset += 4 + level;
          while (offset < len) {
            const inner = source.charCodeAt(offset);
            if (inner === NUL) break;
            if (inner === RIGHT_BRACKET && offset + level + 1 < len) {
              let matched = true;
              for (let i = 1; i <= level; i++)
                if (source.charCodeAt(offset + i) !== EQUALS) {
                  matched = false;
                  break;
                }
              if (matched && source.charCodeAt(offset + level + 1) === RIGHT_BRACKET) {
                offset += level + 2;
                break;
              }
            }
            offset++;
            if (inner === LF) {
              if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
              lineStarts[lineCount++] = offset;
            }
          }
        }
      }
      if (isBlock === false) {
        offset += 2;
        while (offset < len && source.charCodeAt(offset) !== LF && source.charCodeAt(offset) !== NUL) offset++;
        if (offset - startOffset >= 3 && source.charCodeAt(startOffset + 2) === DASH) hasDocComments = true;
      }
      commentStarts.push(startOffset);
      commentEnds.push(offset);
      commentIsBlock.push(isBlock);
      continue;
    }

    if (code >= ZERO && code <= NINE) {
      if (code === ZERO && (source.charCodeAt(offset + 1) === LOWER_X || source.charCodeAt(offset + 1) === UPPER_X)) {
        offset += 2;
        while (offset < len) {
          const digit = source.charCodeAt(offset);
          if (isHexDigitCode(digit) === false && digit !== UNDERSCORE) break;
          offset++;
        }
      } else if (
        code === ZERO &&
        (source.charCodeAt(offset + 1) === LOWER_B || source.charCodeAt(offset + 1) === UPPER_B)
      ) {
        offset += 2;
        while (offset < len) {
          const digit = source.charCodeAt(offset);
          if (digit !== ZERO && digit !== ONE && digit !== UNDERSCORE) break;
          offset++;
        }
      } else {
        while (offset < len) {
          const digit = source.charCodeAt(offset);
          if (isDigitCode(digit) === false && digit !== UNDERSCORE) break;
          offset++;
        }
        if (offset + 1 < len && source.charCodeAt(offset) === DOT && isDigitCode(source.charCodeAt(offset + 1))) {
          offset++;
          while (offset < len) {
            const digit = source.charCodeAt(offset);
            if (isDigitCode(digit) === false && digit !== UNDERSCORE) break;
            offset++;
          }
        }
        if (offset < len) {
          const exp = source.charCodeAt(offset);
          if (exp === LOWER_E || exp === UPPER_E) {
            offset++;
            if (offset < len) {
              const sign = source.charCodeAt(offset);
              if (sign === PLUS || sign === DASH) offset++;
            }
            while (offset < len) {
              const digit = source.charCodeAt(offset);
              if (isDigitCode(digit) === false && digit !== UNDERSCORE) break;
              offset++;
            }
          }
        }
      }
      kind = TokenKind.Number;
    } else if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) {
      offset++;
      while (offset < len) {
        const inner = source.charCodeAt(offset);
        if (inner === code || inner === LF || inner === NUL) break;
        if (inner === BACKSLASH) {
          offset++;
          if (offset < len) {
            const escaped = source.charCodeAt(offset);
            if (escaped !== NUL) {
              offset++;
              if (escaped === LF) {
                if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
                lineStarts[lineCount++] = offset;
              }
            }
          }
        } else offset++;
      }
      if (offset < len && source.charCodeAt(offset) === code) offset++;
      kind = TokenKind.String;
    } else if (code === LEFT_BRACKET) {
      const level = countLongBracketLevelAt(source, offset);
      if (level >= 0) {
        offset += level + 2;
        while (offset < len) {
          const inner = source.charCodeAt(offset);
          if (inner === NUL) break;
          if (inner === RIGHT_BRACKET && offset + level + 1 < len) {
            let matched = true;
            for (let i = 1; i <= level; i++)
              if (source.charCodeAt(offset + i) !== EQUALS) {
                matched = false;
                break;
              }
            if (matched && source.charCodeAt(offset + level + 1) === RIGHT_BRACKET) {
              offset += level + 2;
              break;
            }
          }
          offset++;
          if (inner === LF) {
            if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
            lineStarts[lineCount++] = offset;
          }
        }
        kind = TokenKind.String;
      } else {
        offset++;
        kind = TokenKind.LeftBracket;
      }
    } else if (code === BACKTICK) {
      offset++;
      while (offset < len) {
        const inner = source.charCodeAt(offset);
        if (inner === NUL || inner === BACKTICK) break;
        if (inner === BACKSLASH) {
          offset++;
          if (offset < len) {
            const escaped = source.charCodeAt(offset);
            if (escaped !== NUL) {
              offset++;
              if (escaped === LF) {
                if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
                lineStarts[lineCount++] = offset;
              }
            }
          }
        } else if (inner === LEFT_BRACE) {
          offset++;
          let braceDepth = 1;
          while (offset < len && braceDepth > 0) {
            const nested = source.charCodeAt(offset);
            if (nested === NUL) break;
            if (nested === LEFT_BRACE) braceDepth++;
            else if (nested === RIGHT_BRACE) {
              braceDepth--;
              if (braceDepth === 0) break;
            }
            offset++;
            if (nested === LF) {
              if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
              lineStarts[lineCount++] = offset;
            }
          }
          if (offset < len && source.charCodeAt(offset) === RIGHT_BRACE) offset++;
        } else {
          offset++;
          if (inner === LF) {
            if (lineCount >= lineStarts.length) lineStarts = growLineStarts(lineCount + 1);
            lineStarts[lineCount++] = offset;
          }
        }
      }
      if (offset < len && source.charCodeAt(offset) === BACKTICK) offset++;
      kind = TokenKind.InterpolatedString;
    } else {
      const next = source.charCodeAt(offset + 1);
      switch (code) {
        case DOT:
          if (isDigitCode(next)) {
            offset++;
            while (offset < len) {
              const digit = source.charCodeAt(offset);
              if (isDigitCode(digit) === false && digit !== UNDERSCORE) break;
              offset++;
            }
            if (offset < len) {
              const exp = source.charCodeAt(offset);
              if (exp === LOWER_E || exp === UPPER_E) {
                offset++;
                if (offset < len) {
                  const sign = source.charCodeAt(offset);
                  if (sign === PLUS || sign === DASH) offset++;
                }
                while (offset < len) {
                  const digit = source.charCodeAt(offset);
                  if (isDigitCode(digit) === false && digit !== UNDERSCORE) break;
                  offset++;
                }
              }
            }
            kind = TokenKind.Number;
          } else if (next !== DOT) {
            offset++;
            kind = TokenKind.Dot;
          } else {
            const third = source.charCodeAt(offset + 2);
            if (third === DOT) {
              offset += 3;
              kind = TokenKind.Vararg;
            } else if (third === EQUALS) {
              offset += 3;
              kind = TokenKind.ConcatAssign;
            } else {
              offset += 2;
              kind = TokenKind.Concat;
            }
          }
          break;
        case EQUALS:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.Equal;
          } else {
            offset++;
            kind = TokenKind.Assign;
          }
          break;
        case TILDE:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.NotEqual;
          } else {
            offset++;
            kind = TokenKind.Error;
          }
          break;
        case LESS:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.LessEqual;
          } else {
            offset++;
            kind = TokenKind.Less;
          }
          break;
        case GREATER:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.GreaterEqual;
          } else {
            offset++;
            kind = TokenKind.Greater;
          }
          break;
        case COLON:
          if (next === COLON) {
            offset += 2;
            kind = TokenKind.DoubleColon;
          } else {
            offset++;
            kind = TokenKind.Colon;
          }
          break;
        case DASH:
          if (next === GREATER) {
            offset += 2;
            kind = TokenKind.Arrow;
          } else if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.MinusAssign;
          } else {
            offset++;
            kind = TokenKind.Minus;
          }
          break;
        case SLASH:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.SlashAssign;
          } else if (next !== SLASH) {
            offset++;
            kind = TokenKind.Slash;
          } else if (source.charCodeAt(offset + 2) === EQUALS) {
            offset += 3;
            kind = TokenKind.DoubleSlashAssign;
          } else {
            offset += 2;
            kind = TokenKind.DoubleSlash;
          }
          break;
        case PLUS:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.PlusAssign;
          } else {
            offset++;
            kind = TokenKind.Plus;
          }
          break;
        case STAR:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.StarAssign;
          } else {
            offset++;
            kind = TokenKind.Star;
          }
          break;
        case PERCENT:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.PercentAssign;
          } else {
            offset++;
            kind = TokenKind.Percent;
          }
          break;
        case CARET:
          if (next === EQUALS) {
            offset += 2;
            kind = TokenKind.CaretAssign;
          } else {
            offset++;
            kind = TokenKind.Caret;
          }
          break;
        default:
          offset++;
          kind = TokenKind.Error;
          break;
      }
    }

    if (tokenIndex > tokenLimit) {
      tokens = growTokens(tokenIndex + 3);
      tokenLimit = tokens.length - 3;
    }
    tokens[tokenIndex++] = kind;
    tokens[tokenIndex++] = startOffset;
    tokens[tokenIndex++] = offset;
  }

  if (tokenIndex > tokenLimit) tokens = growTokens(tokenIndex + 3);
  tokens[tokenIndex++] = TokenKind.EOF;
  tokens[tokenIndex++] = len;
  tokens[tokenIndex++] = len;
  const lines = new LineIndex(lineStarts.slice(0, lineCount));
  const comments: Comment[] = [];
  for (let i = 0; i < commentStarts.length; i++) {
    const cStart = commentStarts[i] ?? 0;
    const cEnd = commentEnds[i] ?? cStart;
    comments.push({
      'kind': 'Comment',
      'value': source.slice(cStart, cEnd),
      'isBlock': commentIsBlock[i] ?? false,
      'range': new SourceRange(cStart, cEnd, lines),
    });
  }

  return { source, tokens, 'tokenCount': tokenIndex / 3, lines, comments, hasDocComments };
};

const isDirectiveCommentText = (value: string): boolean =>
  value.startsWith('--!') || value.startsWith('---') || value.includes('@rbxls-');

/**
 * Lexes strictly trailing whitespace, newlines, and non-directive comments starting at `fromOffset`.
 * Returns `undefined` if any significant token, NUL byte, directive comment, or unclosed block comment appears.
 */
export const lexTrailingTrivia = (
  source: string,
  fromOffset: number,
  prevLines: SourceLineIndex,
): TrailingTriviaResult | undefined => {
  const len = source.length;
  let newlineOffsets: number[] | undefined;
  let commentStarts: number[] | undefined;
  let commentEnds: number[] | undefined;
  let commentIsBlock: boolean[] | undefined;
  let offset = fromOffset;

  while (offset < len) {
    const code = source.charCodeAt(offset);
    if (code === SPACE || code === TAB || code === CR) {
      offset++;
      while (offset < len) {
        const next = source.charCodeAt(offset);
        if (next !== SPACE && next !== TAB && next !== CR) break;
        offset++;
      }
      continue;
    }
    if (code === LF) {
      offset++;
      (newlineOffsets ??= []).push(offset);
      continue;
    }
    if (code === DASH && source.charCodeAt(offset + 1) === DASH) {
      const cStart = offset;
      if (source.charCodeAt(offset + 2) === LEFT_BRACKET) {
        const level = countLongBracketLevelAt(source, offset + 2);
        if (level >= 0) {
          offset += 4 + level;
          let closed = false;
          while (offset < len) {
            const inner = source.charCodeAt(offset);
            if (inner === NUL) return undefined;
            if (inner === RIGHT_BRACKET && offset + level + 1 < len) {
              let matched = true;
              for (let i = 1; i <= level; i++)
                if (source.charCodeAt(offset + i) !== EQUALS) {
                  matched = false;
                  break;
                }
              if (matched && source.charCodeAt(offset + level + 1) === RIGHT_BRACKET) {
                offset += level + 2;
                closed = true;
                break;
              }
            }
            offset++;
            if (inner === LF) (newlineOffsets ??= []).push(offset);
          }
          if (closed === false) return undefined;
          const value = source.slice(cStart, offset);
          if (isDirectiveCommentText(value)) return undefined;
          (commentStarts ??= []).push(cStart);
          (commentEnds ??= []).push(offset);
          (commentIsBlock ??= []).push(true);
          continue;
        }
      }
      offset += 2;
      while (offset < len) {
        const inner = source.charCodeAt(offset);
        if (inner === NUL) return undefined;
        if (inner === LF) break;
        offset++;
      }
      const value = source.slice(cStart, offset);
      if (isDirectiveCommentText(value)) return undefined;
      (commentStarts ??= []).push(cStart);
      (commentEnds ??= []).push(offset);
      (commentIsBlock ??= []).push(false);
      continue;
    }
    return undefined;
  }

  const lines = prevLines.extendFrom(fromOffset, newlineOffsets ?? []);
  const comments: Comment[] = [];
  if (commentStarts !== undefined && commentEnds !== undefined && commentIsBlock !== undefined)
    for (let i = 0; i < commentStarts.length; i++) {
      const cStart = commentStarts[i] ?? 0;
      const cEnd = commentEnds[i] ?? cStart;
      comments.push({
        'kind': 'Comment',
        'value': source.slice(cStart, cEnd),
        'isBlock': commentIsBlock[i] ?? false,
        'range': new SourceRange(cStart, cEnd, lines),
      });
    }

  return { comments, lines };
};
