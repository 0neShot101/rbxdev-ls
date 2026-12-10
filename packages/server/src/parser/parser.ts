import { parseDocComment } from '@parser/docComment';
import { lexFlat } from '@parser/lexer';
import { SourceRange, createSourcePosition, rangeEndOffset, rangeStartOffset } from '@parser/range';
import { TokenKindNameByCode } from '@parser/tokens';
import { TokenKind } from '@typings/parser';

import type {
  Chunk,
  Comment,
  CompoundOperator,
  DoStatement,
  ElseifClause,
  ElseifExpressionClause,
  ExportStatement,
  Expression,
  ForGeneric,
  ForNumeric,
  FunctionDeclaration,
  FunctionExpression,
  FunctionName,
  FunctionTypeParam,
  Identifier,
  IfStatement,
  LocalDeclaration,
  LocalFunction,
  NodeRange,
  Parameter,
  RepeatStatement,
  ReturnStatement,
  Statement,
  TableField,
  TableTypeIndexer,
  TableTypeProperty,
  TypeAlias,
  TypeAnnotation,
  TypeParameter,
  UnaryOperator,
  WhileStatement,
} from '@typings/ast';
import type {
  BinaryOpInfo,
  DocComment,
  ParseResult,
  ParserState,
  SourceLineIndex,
  TokenKindValue,
} from '@typings/parser';

const EMPTY: ReadonlyArray<never> = [];

const TOKEN_KIND_COUNT = 74;

const BINARY_OP_TABLE: ReadonlyArray<BinaryOpInfo | undefined> = (() => {
  const table: (BinaryOpInfo | undefined)[] = new Array(TOKEN_KIND_COUNT).fill(undefined);
  table[TokenKind.Or] = { 'operator': 'or', 'precedence': 1, 'rightAssociative': false };
  table[TokenKind.And] = { 'operator': 'and', 'precedence': 2, 'rightAssociative': false };
  table[TokenKind.Less] = { 'operator': '<', 'precedence': 3, 'rightAssociative': false };
  table[TokenKind.Greater] = { 'operator': '>', 'precedence': 3, 'rightAssociative': false };
  table[TokenKind.LessEqual] = { 'operator': '<=', 'precedence': 3, 'rightAssociative': false };
  table[TokenKind.GreaterEqual] = { 'operator': '>=', 'precedence': 3, 'rightAssociative': false };
  table[TokenKind.NotEqual] = { 'operator': '~=', 'precedence': 3, 'rightAssociative': false };
  table[TokenKind.Equal] = { 'operator': '==', 'precedence': 3, 'rightAssociative': false };
  table[TokenKind.Concat] = { 'operator': '..', 'precedence': 4, 'rightAssociative': true };
  table[TokenKind.Plus] = { 'operator': '+', 'precedence': 5, 'rightAssociative': false };
  table[TokenKind.Minus] = { 'operator': '-', 'precedence': 5, 'rightAssociative': false };
  table[TokenKind.Star] = { 'operator': '*', 'precedence': 6, 'rightAssociative': false };
  table[TokenKind.Slash] = { 'operator': '/', 'precedence': 6, 'rightAssociative': false };
  table[TokenKind.DoubleSlash] = { 'operator': '//', 'precedence': 6, 'rightAssociative': false };
  table[TokenKind.Percent] = { 'operator': '%', 'precedence': 6, 'rightAssociative': false };
  table[TokenKind.Caret] = { 'operator': '^', 'precedence': 8, 'rightAssociative': true };
  return table;
})();

const UNARY_OP_TABLE: ReadonlyArray<UnaryOperator | undefined> = (() => {
  const table: (UnaryOperator | undefined)[] = new Array(TOKEN_KIND_COUNT).fill(undefined);
  table[TokenKind.Minus] = '-';
  table[TokenKind.Not] = 'not';
  table[TokenKind.Hash] = '#';
  return table;
})();

const COMPOUND_OP_TABLE: ReadonlyArray<CompoundOperator | undefined> = (() => {
  const table: (CompoundOperator | undefined)[] = new Array(TOKEN_KIND_COUNT).fill(undefined);
  table[TokenKind.PlusAssign] = '+=';
  table[TokenKind.MinusAssign] = '-=';
  table[TokenKind.StarAssign] = '*=';
  table[TokenKind.SlashAssign] = '/=';
  table[TokenKind.DoubleSlashAssign] = '//=';
  table[TokenKind.PercentAssign] = '%=';
  table[TokenKind.CaretAssign] = '^=';
  table[TokenKind.ConcatAssign] = '..=';
  return table;
})();

const RETURN_END_TABLE = new Uint8Array(TOKEN_KIND_COUNT);
RETURN_END_TABLE[TokenKind.End] = 1;
RETURN_END_TABLE[TokenKind.Else] = 1;
RETURN_END_TABLE[TokenKind.Elseif] = 1;
RETURN_END_TABLE[TokenKind.Until] = 1;
RETURN_END_TABLE[TokenKind.Semicolon] = 1;
RETURN_END_TABLE[TokenKind.EOF] = 1;

const CONTEXTUAL_KW_TABLE = new Uint8Array(TOKEN_KIND_COUNT);
CONTEXTUAL_KW_TABLE[TokenKind.Identifier] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Type] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Typeof] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.And] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Or] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Not] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.True] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.False] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Nil] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.If] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Then] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Else] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Elseif] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.End] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Do] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.While] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Repeat] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Until] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.For] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.In] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Function] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Local] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Return] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Break] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Continue] = 1;
CONTEXTUAL_KW_TABLE[TokenKind.Export] = 1;

const currentKind = (state: ParserState): number => state.tokens[state.cursor] ?? TokenKind.EOF;

const currentStart = (state: ParserState): number => state.tokens[state.cursor + 1] ?? 0;

const currentEnd = (state: ParserState): number => state.tokens[state.cursor + 2] ?? 0;

const prevEnd = (state: ParserState): number => (state.cursor >= 3 ? (state.tokens[state.cursor - 1] ?? 0) : 0);

const slotStart = (state: ParserState, slot: number): number => state.tokens[slot + 1] ?? 0;

const slotEnd = (state: ParserState, slot: number): number => state.tokens[slot + 2] ?? 0;

const tokenText = (state: ParserState, slot: number): string =>
  state.source.slice(state.tokens[slot + 1] ?? 0, state.tokens[slot + 2] ?? 0);

const peekKind = (state: ParserState, offset: number): number => {
  const index = state.cursor + offset * 3;
  if (index < 0 || index > state.lastIndex) return TokenKind.EOF;
  return state.tokens[index] ?? TokenKind.EOF;
};

const isAtEnd = (state: ParserState): boolean => currentKind(state) === TokenKind.EOF;

const check = (state: ParserState, kind: TokenKindValue): boolean => currentKind(state) === kind;

const checkAhead = (state: ParserState, offset: number, kind: TokenKindValue): boolean =>
  peekKind(state, offset) === kind;

const advanceSlot = (state: ParserState): number => {
  const slot = state.cursor;
  if (slot < state.lastIndex) state.cursor = slot + 3;
  return slot;
};

const consumeSlot = (state: ParserState, kind: TokenKindValue, message: string): number => {
  if (currentKind(state) === kind) return advanceSlot(state);

  const slot = state.cursor;
  state.errors.push({
    message,
    'range': new SourceRange(slotStart(state, slot), slotEnd(state, slot), state.lines),
  });
  return slot;
};

const match = (state: ParserState, kind: TokenKindValue): boolean => {
  if (currentKind(state) !== kind) return false;
  if (state.cursor < state.lastIndex) state.cursor += 3;
  return true;
};

const createRange = (state: ParserState, startOffset: number, endOffset: number): NodeRange =>
  new SourceRange(startOffset, endOffset, state.lines);

const isBlockEnd = (kind: number): boolean =>
  kind === TokenKind.EOF ||
  kind === TokenKind.End ||
  kind === TokenKind.Else ||
  kind === TokenKind.Elseif ||
  kind === TokenKind.Until;

const isTokenConst = (state: ParserState, slot: number): boolean => {
  const start = state.tokens[slot + 1] ?? 0;
  const end = state.tokens[slot + 2] ?? 0;
  if (end - start !== 5) return false;
  const { source } = state;
  return (
    source.charCodeAt(start) === 99 &&
    source.charCodeAt(start + 1) === 111 &&
    source.charCodeAt(start + 2) === 110 &&
    source.charCodeAt(start + 3) === 115 &&
    source.charCodeAt(start + 4) === 116
  );
};

const isTokenThis = (state: ParserState, slot: number): boolean => {
  const start = state.tokens[slot + 1] ?? 0;
  const end = state.tokens[slot + 2] ?? 0;
  if (end - start !== 4) return false;
  const { source } = state;
  return (
    source.charCodeAt(start) === 116 &&
    source.charCodeAt(start + 1) === 104 &&
    source.charCodeAt(start + 2) === 105 &&
    source.charCodeAt(start + 3) === 115
  );
};

const parseIdentifier = (state: ParserState): Identifier => {
  const slot = consumeSlot(state, TokenKind.Identifier, 'Expected identifier');
  return {
    'kind': 'Identifier',
    'name': tokenText(state, slot),
    'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
  };
};

const parseStringValue = (raw: string): string => {
  if (raw.charCodeAt(0) === 91) {
    let idx = 1;
    while (idx < raw.length && raw.charCodeAt(idx) === 61) idx++;
    if (raw.charCodeAt(idx) === 91) {
      const level = idx - 1;
      const endPattern = ']' + '='.repeat(level) + ']';
      const startIndex = level + 2;
      const endIndex = raw.lastIndexOf(endPattern);
      return raw.slice(startIndex, endIndex);
    }
  }

  const content = raw.slice(1, -1);
  if (content.indexOf('\\') === -1) return content;
  return content.replace(/\\(.)/g, (_, char) => {
    switch (char) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case '\\':
        return '\\';
      case '"':
        return '"';
      case "'":
        return "'";
      default:
        return char;
    }
  });
};

const parseInterpolatedString = (state: ParserState): Expression => {
  const slot = advanceSlot(state);
  const startOffset = slotStart(state, slot);
  const endOffset = slotEnd(state, slot);
  const raw = state.source.slice(startOffset, endOffset);
  const range = createRange(state, startOffset, endOffset);

  return {
    'kind': 'InterpolatedString',
    'parts': [
      {
        'kind': 'StringLiteral',
        'value': raw.slice(1, -1),
        raw,
        range,
      },
    ],
    range,
  };
};

const parsePrimaryExpression = (state: ParserState): Expression => {
  const kind = currentKind(state);

  switch (kind) {
    case TokenKind.Nil: {
      const slot = advanceSlot(state);
      return { 'kind': 'NilLiteral', 'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)) };
    }

    case TokenKind.True: {
      const slot = advanceSlot(state);
      return {
        'kind': 'BooleanLiteral',
        'value': true,
        'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
      };
    }

    case TokenKind.False: {
      const slot = advanceSlot(state);
      return {
        'kind': 'BooleanLiteral',
        'value': false,
        'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
      };
    }

    case TokenKind.Number: {
      const slot = advanceSlot(state);
      const raw = tokenText(state, slot);
      return {
        'kind': 'NumberLiteral',
        'value': raw.indexOf('_') !== -1 ? parseFloat(raw.replace(/_/g, '')) : parseFloat(raw),
        raw,
        'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
      };
    }

    case TokenKind.String: {
      const slot = advanceSlot(state);
      const raw = tokenText(state, slot);
      return {
        'kind': 'StringLiteral',
        'value': parseStringValue(raw),
        raw,
        'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
      };
    }

    case TokenKind.InterpolatedString:
      return parseInterpolatedString(state);

    case TokenKind.Vararg: {
      const slot = advanceSlot(state);
      return { 'kind': 'VarargExpression', 'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)) };
    }

    case TokenKind.Identifier:
      return parseIdentifier(state);

    case TokenKind.Type:
    case TokenKind.Typeof: {
      const slot = advanceSlot(state);
      return {
        'kind': 'Identifier',
        'name': tokenText(state, slot),
        'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
      };
    }

    case TokenKind.LeftParen:
      return parseParenthesizedExpression(state);

    case TokenKind.LeftBrace:
      return parseTableExpression(state);

    case TokenKind.Function:
      return parseFunctionExpression(state);

    case TokenKind.If:
      return parseIfExpression(state);

    default: {
      const startOffset = currentStart(state);
      const endOffset = currentEnd(state);
      const message = `Unexpected token: ${TokenKindNameByCode[kind] ?? 'Unknown'}`;
      const range = createRange(state, startOffset, endOffset);
      state.errors.push({ message, range });
      advanceSlot(state);
      return {
        'kind': 'ErrorExpression',
        message,
        range,
      };
    }
  }
};

const parseParenthesizedExpression = (state: ParserState): Expression => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.LeftParen, 'Expected (');
  const expression = parseExpression(state);
  const endSlot = consumeSlot(state, TokenKind.RightParen, 'Expected )');
  return {
    'kind': 'ParenthesizedExpression',
    expression,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseTableExpression = (state: ParserState): Expression => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.LeftBrace, 'Expected {');

  let fields: TableField[] | undefined;

  while (check(state, TokenKind.RightBrace) === false && isAtEnd(state) === false) {
    (fields ??= []).push(parseTableField(state));

    if (check(state, TokenKind.Comma) || check(state, TokenKind.Semicolon)) advanceSlot(state);
    else break;
  }

  const endSlot = consumeSlot(state, TokenKind.RightBrace, 'Expected }');
  return {
    'kind': 'TableExpression',
    'fields': fields ?? EMPTY,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const isIdentifierLike = (state: ParserState): boolean => (CONTEXTUAL_KW_TABLE[currentKind(state)] ?? 0) === 1;

const parseIdentifierLike = (state: ParserState): Identifier => {
  if ((CONTEXTUAL_KW_TABLE[currentKind(state)] ?? 0) === 1) {
    const slot = advanceSlot(state);
    return {
      'kind': 'Identifier',
      'name': tokenText(state, slot),
      'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
    };
  }
  return parseIdentifier(state);
};

const parseTableField = (state: ParserState): TableField => {
  const startOffset = currentStart(state);

  if (check(state, TokenKind.LeftBracket)) {
    advanceSlot(state);
    const index = parseExpression(state);
    consumeSlot(state, TokenKind.RightBracket, 'Expected ]');
    consumeSlot(state, TokenKind.Assign, 'Expected =');
    const value = parseExpression(state);
    return {
      'kind': 'TableFieldIndex',
      index,
      value,
      'range': createRange(state, startOffset, rangeEndOffset(value.range)),
    };
  }

  if (isIdentifierLike(state) && peekKind(state, 1) === TokenKind.Assign) {
    const key = parseIdentifierLike(state);
    consumeSlot(state, TokenKind.Assign, 'Expected =');
    const value = parseExpression(state);
    return {
      'kind': 'TableFieldKey',
      key,
      value,
      'range': createRange(state, startOffset, rangeEndOffset(value.range)),
    };
  }

  const value = parseExpression(state);
  return {
    'kind': 'TableFieldValue',
    value,
    'range': createRange(state, startOffset, rangeEndOffset(value.range)),
  };
};

const parseFunctionExpression = (state: ParserState): FunctionExpression => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Function, 'Expected function');

  const typeParams = parseOptionalTypeParameters(state);
  const { params, isVariadic } = parseParameters(state);
  const returnType = parseOptionalReturnType(state);
  const body = parseBlock(state);
  const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');

  return {
    'kind': 'FunctionExpression',
    typeParams,
    params,
    returnType,
    body,
    isVariadic,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseOptionalTypeParameters = (state: ParserState): ReadonlyArray<TypeParameter> | undefined => {
  if (check(state, TokenKind.Less) === false) return undefined;
  advanceSlot(state);

  const params: TypeParameter[] = [];

  do {
    const startOffset = currentStart(state);
    const nameSlot = consumeSlot(state, TokenKind.Identifier, 'Expected type parameter name');

    params.push({
      'kind': 'TypeParameter',
      'name': tokenText(state, nameSlot),
      'constraint': undefined,
      'defaultType': undefined,
      'range': createRange(state, startOffset, prevEnd(state)),
    });
  } while (match(state, TokenKind.Comma));

  consumeSlot(state, TokenKind.Greater, 'Expected >');
  return params;
};

const parseParameters = (state: ParserState) => {
  consumeSlot(state, TokenKind.LeftParen, 'Expected (');

  let params: Parameter[] | undefined;
  let isVariadic = false;

  while (check(state, TokenKind.RightParen) === false && isAtEnd(state) === false) {
    const startOffset = currentStart(state);

    if (check(state, TokenKind.Vararg)) {
      advanceSlot(state);
      isVariadic = true;

      let type: TypeAnnotation | undefined;
      if (check(state, TokenKind.Colon)) {
        advanceSlot(state);
        type = parseTypeAnnotation(state);
      }

      (params ??= []).push({
        'kind': 'Parameter',
        'name': undefined,
        type,
        'isVariadic': true,
        'range': createRange(state, startOffset, prevEnd(state)),
      });
      break;
    }

    const name = parseIdentifier(state);

    let type: TypeAnnotation | undefined;
    if (check(state, TokenKind.Colon)) {
      advanceSlot(state);
      type = parseTypeAnnotation(state);
    }

    (params ??= []).push({
      'kind': 'Parameter',
      name,
      type,
      'isVariadic': false,
      'range': createRange(state, startOffset, prevEnd(state)),
    });

    if (check(state, TokenKind.Comma) === false) break;
    advanceSlot(state);
  }

  consumeSlot(state, TokenKind.RightParen, 'Expected )');
  return { 'params': params ?? EMPTY, isVariadic };
};

const parseOptionalReturnType = (state: ParserState): TypeAnnotation | undefined => {
  if (check(state, TokenKind.Colon) === false) return undefined;
  advanceSlot(state);
  return parseTypeAnnotation(state);
};

const parseIfExpression = (state: ParserState): Expression => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.If, 'Expected if');

  const condition = parseExpression(state);
  consumeSlot(state, TokenKind.Then, 'Expected then');
  const thenExpr = parseExpression(state);

  let elseifExprs: ElseifExpressionClause[] | undefined;

  while (check(state, TokenKind.Elseif)) {
    const elseifStart = currentStart(state);
    advanceSlot(state);
    const elseifCondition = parseExpression(state);
    consumeSlot(state, TokenKind.Then, 'Expected then');
    const elseifThenExpr = parseExpression(state);
    (elseifExprs ??= []).push({
      'kind': 'ElseifExpressionClause',
      'condition': elseifCondition,
      'thenExpr': elseifThenExpr,
      'range': createRange(state, elseifStart, rangeEndOffset(elseifThenExpr.range)),
    });
  }

  consumeSlot(state, TokenKind.Else, 'Expected else');
  const elseExpr = parseExpression(state);

  return {
    'kind': 'IfExpression',
    condition,
    thenExpr,
    'elseifExprs': elseifExprs ?? EMPTY,
    elseExpr,
    'range': createRange(state, startOffset, rangeEndOffset(elseExpr.range)),
  };
};

const parseSuffixExpression = (state: ParserState): Expression => {
  let expr = parsePrimaryExpression(state);

  while (true)
    switch (currentKind(state)) {
      case TokenKind.Dot: {
        advanceSlot(state);
        const property = parseIdentifierLike(state);
        expr = {
          'kind': 'MemberExpression',
          'object': expr,
          property,
          'range': createRange(state, rangeStartOffset(expr.range), rangeEndOffset(property.range)),
        };
        break;
      }
      case TokenKind.LeftBracket: {
        advanceSlot(state);
        const index = parseExpression(state);
        const endSlot = consumeSlot(state, TokenKind.RightBracket, 'Expected ]');
        expr = {
          'kind': 'IndexExpression',
          'object': expr,
          index,
          'range': createRange(state, rangeStartOffset(expr.range), slotEnd(state, endSlot)),
        };
        break;
      }
      case TokenKind.Colon: {
        advanceSlot(state);
        const method = parseIdentifierLike(state);
        const args = parseCallArguments(state);
        expr = {
          'kind': 'MethodCallExpression',
          'object': expr,
          method,
          args,
          'range': createRange(
            state,
            rangeStartOffset(expr.range),
            currentKind(state) === TokenKind.EOF ? prevEnd(state) : currentStart(state),
          ),
        };
        break;
      }
      case TokenKind.LeftParen:
      case TokenKind.LeftBrace:
      case TokenKind.String: {
        const args = parseCallArguments(state);
        expr = {
          'kind': 'CallExpression',
          'callee': expr,
          args,
          'range': createRange(
            state,
            rangeStartOffset(expr.range),
            currentKind(state) === TokenKind.EOF ? prevEnd(state) : currentStart(state),
          ),
        };
        break;
      }
      case TokenKind.DoubleColon: {
        advanceSlot(state);
        const type = parseTypeAnnotation(state);
        expr = {
          'kind': 'TypeCastExpression',
          'expression': expr,
          type,
          'range': createRange(state, rangeStartOffset(expr.range), rangeEndOffset(type.range)),
        };
        break;
      }
      default:
        return expr;
    }
};

const parseCallArguments = (state: ParserState): ReadonlyArray<Expression> => {
  if (check(state, TokenKind.String)) {
    const slot = advanceSlot(state);
    const raw = tokenText(state, slot);
    return [
      {
        'kind': 'StringLiteral',
        'value': parseStringValue(raw),
        raw,
        'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)),
      },
    ];
  }

  if (check(state, TokenKind.LeftBrace)) return [parseTableExpression(state)];

  consumeSlot(state, TokenKind.LeftParen, 'Expected (');

  if (check(state, TokenKind.RightParen)) {
    advanceSlot(state);
    return EMPTY;
  }

  const args: Expression[] = [];

  while (check(state, TokenKind.RightParen) === false && isAtEnd(state) === false) {
    args.push(parseExpression(state));
    if (check(state, TokenKind.Comma) === false) break;
    advanceSlot(state);
  }

  consumeSlot(state, TokenKind.RightParen, 'Expected )');
  return args;
};

const parseUnaryExpression = (state: ParserState): Expression => {
  const operator = UNARY_OP_TABLE[currentKind(state)];
  if (operator === undefined) return parseSuffixExpression(state);

  const slot = advanceSlot(state);
  const operand = parseUnaryExpression(state);
  return {
    'kind': 'UnaryExpression',
    operator,
    operand,
    'range': createRange(state, slotStart(state, slot), rangeEndOffset(operand.range)),
  };
};

const parseBinaryExpression = (state: ParserState, minPrecedence = 0): Expression => {
  let left = parseUnaryExpression(state);

  while (true) {
    const info = BINARY_OP_TABLE[currentKind(state)];
    if (info === undefined || info.precedence < minPrecedence) break;

    advanceSlot(state);

    const nextMinPrecedence = info.rightAssociative ? info.precedence : info.precedence + 1;
    const right = parseBinaryExpression(state, nextMinPrecedence);

    left = {
      'kind': 'BinaryExpression',
      'operator': info.operator,
      left,
      right,
      'range': createRange(state, rangeStartOffset(left.range), rangeEndOffset(right.range)),
    };
  }

  return left;
};

const parseExpression = (state: ParserState): Expression => parseBinaryExpression(state);

const parseTypeAnnotation = (state: ParserState): TypeAnnotation => parseUnionType(state);

const parseUnionType = (state: ParserState): TypeAnnotation => {
  let left = parseIntersectionType(state);

  while (check(state, TokenKind.Pipe)) {
    advanceSlot(state);
    const right = parseIntersectionType(state);
    left = {
      'kind': 'UnionType',
      'types': left.kind === 'UnionType' ? [...left.types, right] : [left, right],
      'range': createRange(state, rangeStartOffset(left.range), rangeEndOffset(right.range)),
    };
  }

  return left;
};

const parseIntersectionType = (state: ParserState): TypeAnnotation => {
  let left = parsePrimaryType(state);

  while (check(state, TokenKind.Ampersand)) {
    advanceSlot(state);
    const right = parsePrimaryType(state);
    left = {
      'kind': 'IntersectionType',
      'types': left.kind === 'IntersectionType' ? [...left.types, right] : [left, right],
      'range': createRange(state, rangeStartOffset(left.range), rangeEndOffset(right.range)),
    };
  }

  return left;
};

const parsePrimaryType = (state: ParserState): TypeAnnotation => {
  const startOffset = currentStart(state);
  const startEndOffset = currentEnd(state);
  let type: TypeAnnotation;

  if (check(state, TokenKind.Typeof)) {
    advanceSlot(state);
    consumeSlot(state, TokenKind.LeftParen, 'Expected (');
    const expression = parseExpression(state);
    const endSlot = consumeSlot(state, TokenKind.RightParen, 'Expected )');
    type = {
      'kind': 'TypeofType',
      expression,
      'range': createRange(state, startOffset, slotEnd(state, endSlot)),
    };
  } else if (check(state, TokenKind.LeftParen)) type = parseFunctionOrParenType(state);
  else if (check(state, TokenKind.LeftBrace)) type = parseTableType(state);
  else if (check(state, TokenKind.Vararg)) {
    advanceSlot(state);
    const inner = parsePrimaryType(state);
    type = {
      'kind': 'VariadicType',
      'type': inner,
      'range': createRange(state, startOffset, rangeEndOffset(inner.range)),
    };
  } else if (check(state, TokenKind.String)) {
    const slot = advanceSlot(state);
    type = {
      'kind': 'TypeLiteral',
      'baseType': 'string',
      'value': parseStringValue(tokenText(state, slot)),
      'range': createRange(state, startOffset, slotEnd(state, slot)),
    };
  } else if (check(state, TokenKind.Number)) {
    const slot = advanceSlot(state);
    type = {
      'kind': 'TypeLiteral',
      'baseType': 'number',
      'value': Number(tokenText(state, slot)),
      'range': createRange(state, startOffset, slotEnd(state, slot)),
    };
  } else if (check(state, TokenKind.True)) {
    advanceSlot(state);
    type = {
      'kind': 'TypeLiteral',
      'baseType': 'boolean',
      'value': true,
      'range': createRange(state, startOffset, startEndOffset),
    };
  } else if (check(state, TokenKind.False)) {
    advanceSlot(state);
    type = {
      'kind': 'TypeLiteral',
      'baseType': 'boolean',
      'value': false,
      'range': createRange(state, startOffset, startEndOffset),
    };
  } else if (check(state, TokenKind.Nil)) {
    advanceSlot(state);
    type = {
      'kind': 'TypeReference',
      'name': 'nil',
      'module': undefined,
      'typeArgs': undefined,
      'range': createRange(state, startOffset, startEndOffset),
    };
  } else if (check(state, TokenKind.Identifier)) type = parseTypeReference(state);
  else {
    const errRange = createRange(state, startOffset, startEndOffset);
    state.errors.push({
      'message': `Unexpected token in type: ${TokenKindNameByCode[currentKind(state)] ?? 'Unknown'}`,
      'range': errRange,
    });
    advanceSlot(state);
    return { 'kind': 'ErrorType', 'message': 'Unexpected token', 'range': errRange };
  }

  if (check(state, TokenKind.Question)) {
    const qSlot = advanceSlot(state);
    type = {
      'kind': 'OptionalType',
      type,
      'range': createRange(state, startOffset, slotEnd(state, qSlot)),
    };
  }

  return type;
};

const parseTypeReference = (state: ParserState): TypeAnnotation => {
  const startOffset = currentStart(state);
  let name = tokenText(state, consumeSlot(state, TokenKind.Identifier, 'Expected type name'));
  let moduleName: string | undefined;

  if (check(state, TokenKind.Dot)) {
    advanceSlot(state);
    moduleName = name;
    name = tokenText(state, consumeSlot(state, TokenKind.Identifier, 'Expected type name'));
  }

  let typeArgs: TypeAnnotation[] | undefined;
  if (check(state, TokenKind.Less)) {
    advanceSlot(state);
    typeArgs = [];

    while (check(state, TokenKind.Greater) === false && isAtEnd(state) === false) {
      typeArgs.push(parseTypeAnnotation(state));
      if (check(state, TokenKind.Comma) === false) break;
      advanceSlot(state);
    }

    consumeSlot(state, TokenKind.Greater, 'Expected >');
  }

  return {
    'kind': 'TypeReference',
    name,
    'module': moduleName,
    typeArgs,
    'range': createRange(state, startOffset, prevEnd(state)),
  };
};

const parseFunctionOrParenType = (state: ParserState): TypeAnnotation => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.LeftParen, 'Expected (');

  let params: FunctionTypeParam[] | undefined;
  let isVariadic = false;
  let thisType: TypeAnnotation | undefined;

  while (check(state, TokenKind.RightParen) === false && isAtEnd(state) === false) {
    const paramStart = currentStart(state);

    if (check(state, TokenKind.Identifier) && isTokenThis(state, state.cursor)) {
      advanceSlot(state);
      consumeSlot(state, TokenKind.Colon, 'Expected :');
      thisType = parseTypeAnnotation(state);

      if (check(state, TokenKind.Comma)) advanceSlot(state);
      continue;
    }

    if (check(state, TokenKind.Vararg)) {
      advanceSlot(state);
      const type = parseTypeAnnotation(state);
      (params ??= []).push({
        'kind': 'FunctionTypeParam',
        'name': undefined,
        type,
        'range': createRange(state, paramStart, rangeEndOffset(type.range)),
      });
      isVariadic = true;
      break;
    }

    let paramName: string | undefined;
    let paramType: TypeAnnotation;

    if (check(state, TokenKind.Identifier) && peekKind(state, 1) === TokenKind.Colon) {
      paramName = tokenText(state, advanceSlot(state));
      advanceSlot(state);
      paramType = parseTypeAnnotation(state);
    } else paramType = parseTypeAnnotation(state);

    (params ??= []).push({
      'kind': 'FunctionTypeParam',
      'name': paramName,
      'type': paramType,
      'range': createRange(state, paramStart, rangeEndOffset(paramType.range)),
    });

    if (check(state, TokenKind.Comma) === false) break;
    advanceSlot(state);
  }

  const closeSlot = consumeSlot(state, TokenKind.RightParen, 'Expected )');

  if (check(state, TokenKind.Arrow)) {
    advanceSlot(state);
    const returnType = parseTypeAnnotation(state);
    return {
      'kind': 'FunctionType',
      'typeParams': undefined,
      thisType,
      'params': params ?? EMPTY,
      returnType,
      isVariadic,
      'range': createRange(state, startOffset, rangeEndOffset(returnType.range)),
    };
  }

  const first = params?.[0];
  const closeEnd = slotEnd(state, closeSlot);
  if (first === undefined)
    return {
      'kind': 'TypeReference',
      'name': 'nil',
      'module': undefined,
      'typeArgs': undefined,
      'range': createRange(state, startOffset, closeEnd),
    };

  if ((params?.length ?? 0) > 1 || first.name === undefined)
    return {
      'kind': 'ParenthesizedType',
      'type': first.type,
      'range': createRange(state, startOffset, closeEnd),
    };

  const errRange = createRange(state, startOffset, closeEnd);
  state.errors.push({
    'message': 'Expected -> for function type',
    'range': errRange,
  });
  return { 'kind': 'ErrorType', 'message': 'Malformed type', 'range': errRange };
};

const parseTableType = (state: ParserState): TypeAnnotation => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.LeftBrace, 'Expected {');

  let properties: TableTypeProperty[] | undefined;
  let indexer: TableTypeIndexer | undefined;

  while (check(state, TokenKind.RightBrace) === false && isAtEnd(state) === false) {
    const propStart = currentStart(state);

    if (check(state, TokenKind.LeftBracket)) {
      advanceSlot(state);
      const keyType = parseTypeAnnotation(state);
      consumeSlot(state, TokenKind.RightBracket, 'Expected ]');
      consumeSlot(state, TokenKind.Colon, 'Expected :');
      const valueType = parseTypeAnnotation(state);
      indexer = {
        'kind': 'TableTypeIndexer',
        keyType,
        valueType,
        'range': createRange(state, propStart, rangeEndOffset(valueType.range)),
      };
    } else if (check(state, TokenKind.Identifier) && peekKind(state, 1) === TokenKind.Colon) {
      const name = tokenText(state, advanceSlot(state));
      consumeSlot(state, TokenKind.Colon, 'Expected :');
      const type = parseTypeAnnotation(state);
      (properties ??= []).push({
        'kind': 'TableTypeProperty',
        name,
        type,
        'isReadonly': false,
        'range': createRange(state, propStart, rangeEndOffset(type.range)),
      });
    } else {
      const elementType = parseTypeAnnotation(state);
      indexer = {
        'kind': 'TableTypeIndexer',
        'keyType': {
          'kind': 'TypeReference',
          'name': 'number',
          'module': undefined,
          'typeArgs': undefined,
          'range': elementType.range,
        },
        'valueType': elementType,
        'range': createRange(state, propStart, rangeEndOffset(elementType.range)),
      };
    }

    if (check(state, TokenKind.Comma) || check(state, TokenKind.Semicolon)) advanceSlot(state);
    else break;
  }

  const endSlot = consumeSlot(state, TokenKind.RightBrace, 'Expected }');
  return {
    'kind': 'TableType',
    'properties': properties ?? EMPTY,
    indexer,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseStatement = (state: ParserState): Statement => {
  const kind = currentKind(state);

  switch (kind) {
    case TokenKind.Local:
      return parseLocalStatement(state);
    case TokenKind.Function:
      return parseFunctionStatement(state);
    case TokenKind.If:
      return parseIfStatement(state);
    case TokenKind.While:
      return parseWhileStatement(state);
    case TokenKind.Repeat:
      return parseRepeatStatement(state);
    case TokenKind.For:
      return parseForStatement(state);
    case TokenKind.Do:
      return parseDoStatement(state);
    case TokenKind.Return:
      return parseReturnStatement(state);
    case TokenKind.Break: {
      const slot = advanceSlot(state);
      return { 'kind': 'BreakStatement', 'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)) };
    }
    case TokenKind.Continue: {
      const slot = advanceSlot(state);
      return { 'kind': 'ContinueStatement', 'range': createRange(state, slotStart(state, slot), slotEnd(state, slot)) };
    }
    case TokenKind.Type:
      if (checkAhead(state, 1, TokenKind.Identifier)) return parseTypeAliasStatement(state);
      return parseExpressionStatement(state);
    case TokenKind.Export:
      return parseExportStatement(state);
    default:
      if (kind === TokenKind.Identifier && isTokenConst(state, state.cursor)) {
        const next = peekKind(state, 1);
        if (next === TokenKind.Identifier || next === TokenKind.Function) return parseLocalStatement(state, true);
      }
      return parseExpressionStatement(state);
  }
};

const parseLocalStatement = (state: ParserState, isConst = false): LocalDeclaration | LocalFunction => {
  const docComment = collectDocComment(state);
  const startOffset = currentStart(state);
  advanceSlot(state);

  if (check(state, TokenKind.Function)) {
    advanceSlot(state);
    const name = parseIdentifier(state);
    const typeParams = parseOptionalTypeParameters(state);
    const { params, isVariadic } = parseParameters(state);
    const returnType = parseOptionalReturnType(state);
    const body = parseBlock(state);
    const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');
    const range = createRange(state, startOffset, slotEnd(state, endSlot));

    const func: FunctionExpression = {
      'kind': 'FunctionExpression',
      typeParams,
      params,
      returnType,
      body,
      isVariadic,
      range,
    };

    return {
      'kind': 'LocalFunction',
      isConst,
      name,
      func,
      docComment,
      range,
    };
  }

  const names: Identifier[] = [];
  const types: (TypeAnnotation | undefined)[] = [];

  do {
    names.push(parseIdentifier(state));

    if (check(state, TokenKind.Colon)) {
      advanceSlot(state);
      types.push(parseTypeAnnotation(state));
    } else types.push(undefined);
  } while (match(state, TokenKind.Comma));

  let values: Expression[] | undefined;
  if (match(state, TokenKind.Assign)) {
    values = [];
    do values.push(parseExpression(state));
    while (match(state, TokenKind.Comma));
  }

  const finalValues = values ?? EMPTY;
  if (isConst && finalValues.length < names.length) {
    const last = finalValues[finalValues.length - 1];
    if (last?.kind !== 'CallExpression' && last?.kind !== 'MethodCallExpression' && last?.kind !== 'VarargExpression')
      state.errors.push({
        'message': 'Missing initializer in const declaration',
        'range': createRange(state, startOffset, last !== undefined ? rangeEndOffset(last.range) : prevEnd(state)),
      });
  }

  return {
    'kind': 'LocalDeclaration',
    isConst,
    names,
    types,
    'values': finalValues,
    docComment,
    'range': createRange(state, startOffset, prevEnd(state)),
  };
};

const parseFunctionStatement = (state: ParserState): FunctionDeclaration => {
  const docComment = collectDocComment(state);
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Function, 'Expected function');

  const funcName = parseFunctionName(state);
  const typeParams = parseOptionalTypeParameters(state);
  const { params, isVariadic } = parseParameters(state);
  const returnType = parseOptionalReturnType(state);
  const body = parseBlock(state);
  const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');
  const range = createRange(state, startOffset, slotEnd(state, endSlot));

  const func: FunctionExpression = {
    'kind': 'FunctionExpression',
    typeParams,
    params,
    returnType,
    body,
    isVariadic,
    range,
  };

  return {
    'kind': 'FunctionDeclaration',
    'name': funcName,
    func,
    docComment,
    'isLocal': false,
    range,
  };
};

const parseFunctionName = (state: ParserState): FunctionName => {
  const startOffset = currentStart(state);
  const base = parseIdentifier(state);
  let path: Identifier[] | undefined;
  let method: Identifier | undefined;

  while (check(state, TokenKind.Dot)) {
    advanceSlot(state);
    (path ??= []).push(parseIdentifier(state));
  }

  if (check(state, TokenKind.Colon)) {
    advanceSlot(state);
    method = parseIdentifier(state);
  }

  return {
    'kind': 'FunctionName',
    base,
    'path': path ?? EMPTY,
    method,
    'range': createRange(state, startOffset, prevEnd(state)),
  };
};

const parseIfStatement = (state: ParserState): IfStatement => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.If, 'Expected if');

  const condition = parseExpression(state);
  const thenSlot = consumeSlot(state, TokenKind.Then, 'Expected then');
  const thenBody = parseBlock(state);
  const thenRange = createRange(state, slotEnd(state, thenSlot), prevEnd(state));

  let elseifClauses: ElseifClause[] | undefined;

  while (check(state, TokenKind.Elseif)) {
    const elseifStart = currentStart(state);
    advanceSlot(state);
    const elseifCondition = parseExpression(state);
    consumeSlot(state, TokenKind.Then, 'Expected then');
    const elseifBody = parseBlock(state);
    (elseifClauses ??= []).push({
      'kind': 'ElseifClause',
      'condition': elseifCondition,
      'body': elseifBody,
      'range': createRange(state, elseifStart, prevEnd(state)),
    });
  }

  let elseBody: ReadonlyArray<Statement> | undefined;
  if (check(state, TokenKind.Else)) {
    advanceSlot(state);
    elseBody = parseBlock(state);
  }

  const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');

  return {
    'kind': 'IfStatement',
    condition,
    thenBody,
    thenRange,
    'elseifClauses': elseifClauses ?? EMPTY,
    elseBody,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseWhileStatement = (state: ParserState): WhileStatement => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.While, 'Expected while');

  const condition = parseExpression(state);
  consumeSlot(state, TokenKind.Do, 'Expected do');
  const body = parseBlock(state);
  const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');

  return {
    'kind': 'WhileStatement',
    condition,
    body,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseRepeatStatement = (state: ParserState): RepeatStatement => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Repeat, 'Expected repeat');

  const body = parseBlock(state);
  consumeSlot(state, TokenKind.Until, 'Expected until');
  const condition = parseExpression(state);

  return {
    'kind': 'RepeatStatement',
    body,
    condition,
    'range': createRange(state, startOffset, rangeEndOffset(condition.range)),
  };
};

const parseForStatement = (state: ParserState): ForNumeric | ForGeneric => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.For, 'Expected for');

  const firstVar = parseIdentifier(state);

  if (check(state, TokenKind.Assign)) {
    advanceSlot(state);
    const startExpr = parseExpression(state);
    consumeSlot(state, TokenKind.Comma, 'Expected ,');
    const endExpr = parseExpression(state);

    let stepExpr: Expression | undefined;
    if (check(state, TokenKind.Comma)) {
      advanceSlot(state);
      stepExpr = parseExpression(state);
    }

    const doSlot = consumeSlot(state, TokenKind.Do, 'Expected do');
    const bodyStart = createSourcePosition(slotEnd(state, doSlot), state.lines);
    const body = parseBlock(state);
    const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');

    return {
      'kind': 'ForNumeric',
      'variable': firstVar,
      'start': startExpr,
      'end': endExpr,
      'step': stepExpr,
      body,
      bodyStart,
      'range': createRange(state, startOffset, slotEnd(state, endSlot)),
    };
  }

  const variables: Identifier[] = [firstVar];
  while (check(state, TokenKind.Comma)) {
    advanceSlot(state);
    variables.push(parseIdentifier(state));
  }

  consumeSlot(state, TokenKind.In, 'Expected in');

  const iterators: Expression[] = [];
  do iterators.push(parseExpression(state));
  while (match(state, TokenKind.Comma));

  const doSlot = consumeSlot(state, TokenKind.Do, 'Expected do');
  const bodyStart = createSourcePosition(slotEnd(state, doSlot), state.lines);
  const body = parseBlock(state);
  const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');

  return {
    'kind': 'ForGeneric',
    variables,
    iterators,
    body,
    bodyStart,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseDoStatement = (state: ParserState): DoStatement => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Do, 'Expected do');
  const body = parseBlock(state);
  const endSlot = consumeSlot(state, TokenKind.End, 'Expected end');

  return {
    'kind': 'DoStatement',
    body,
    'range': createRange(state, startOffset, slotEnd(state, endSlot)),
  };
};

const parseReturnStatement = (state: ParserState): ReturnStatement => {
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Return, 'Expected return');

  let values: Expression[] | undefined;

  if (isAtEnd(state) === false && (RETURN_END_TABLE[currentKind(state)] ?? 0) === 0) {
    values = [];
    do values.push(parseExpression(state));
    while (match(state, TokenKind.Comma));
  }

  return {
    'kind': 'ReturnStatement',
    'values': values ?? EMPTY,
    'range': createRange(state, startOffset, prevEnd(state)),
  };
};

const parseTypeAliasStatement = (state: ParserState, existingDocComment?: DocComment): TypeAlias => {
  const docComment = existingDocComment ?? collectDocComment(state);
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Type, 'Expected type');

  const name = parseIdentifier(state);
  const typeParams = parseOptionalTypeParameters(state);
  consumeSlot(state, TokenKind.Assign, 'Expected =');
  const type = parseTypeAnnotation(state);

  return {
    'kind': 'TypeAlias',
    name,
    typeParams,
    type,
    docComment,
    'range': createRange(state, startOffset, rangeEndOffset(type.range)),
  };
};

const parseExportStatement = (state: ParserState): ExportStatement => {
  const docComment = collectDocComment(state);
  const startOffset = currentStart(state);
  consumeSlot(state, TokenKind.Export, 'Expected export');

  const declaration = parseTypeAliasStatement(state, docComment);

  return {
    'kind': 'ExportStatement',
    declaration,
    'range': createRange(state, startOffset, rangeEndOffset(declaration.range)),
  };
};

const parseExpressionStatement = (state: ParserState): Statement => {
  const startOffset = currentStart(state);
  const expr = parseSuffixExpression(state);

  if (check(state, TokenKind.Assign) || check(state, TokenKind.Comma)) {
    const targets: Expression[] = [expr];

    while (check(state, TokenKind.Comma)) {
      advanceSlot(state);
      targets.push(parseSuffixExpression(state));
    }

    consumeSlot(state, TokenKind.Assign, 'Expected =');

    const values: Expression[] = [];
    do values.push(parseExpression(state));
    while (match(state, TokenKind.Comma));

    return {
      'kind': 'Assignment',
      targets,
      values,
      'range': createRange(state, startOffset, prevEnd(state)),
    };
  }

  const compoundOp = COMPOUND_OP_TABLE[currentKind(state)];
  if (compoundOp !== undefined) {
    advanceSlot(state);
    const value = parseExpression(state);

    return {
      'kind': 'CompoundAssignment',
      'target': expr,
      'operator': compoundOp,
      value,
      'range': createRange(state, startOffset, rangeEndOffset(value.range)),
    };
  }

  if (expr.kind === 'CallExpression' || expr.kind === 'MethodCallExpression')
    return {
      'kind': 'CallStatement',
      'expression': expr,
      'range': expr.range,
    };

  state.errors.push({
    'message': 'Expression is not a valid statement',
    'range': expr.range,
  });

  return {
    'kind': 'ErrorStatement',
    'message': 'Expression is not a valid statement',
    'range': expr.range,
  };
};

const parseBlock = (state: ParserState): ReadonlyArray<Statement> => {
  let statements: Statement[] | undefined;

  while (true) {
    while (check(state, TokenKind.Semicolon)) advanceSlot(state);

    if (isBlockEnd(currentKind(state))) break;

    (statements ??= []).push(parseStatement(state));
  }

  return statements ?? EMPTY;
};

/**
 * Collects the `---` comment lines directly above the current token. Only trivia separates adjacent significant
 * tokens, so the candidates are the comments after the previous token; any other comment ends the run.
 */
const collectDocComment = (state: ParserState): DocComment | undefined => {
  if (state.hasDocComments === false) return undefined;
  const { comments } = state;
  if (comments.length === 0) return undefined;

  const target = currentStart(state);
  const floor = state.cursor >= 3 ? (state.tokens[state.cursor - 1] ?? 0) : state.initialFloor;
  if (target - floor < 3) return undefined;

  let cursor = state.commentCursor;
  const prevComment = cursor > 0 ? comments[cursor - 1] : undefined;
  if (prevComment !== undefined && rangeStartOffset(prevComment.range) >= target) {
    let low = 0;
    let high = cursor;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const midComment = comments[middle];
      if ((midComment !== undefined ? rangeStartOffset(midComment.range) : target) < target) low = middle + 1;
      else high = middle;
    }
    cursor = low;
  } else
    while (cursor < comments.length) {
      const item = comments[cursor];
      if ((item !== undefined ? rangeStartOffset(item.range) : target) >= target) break;
      cursor++;
    }

  state.commentCursor = cursor;
  if (cursor === 0) return undefined;

  const last = comments[cursor - 1];
  if (last === undefined || rangeStartOffset(last.range) < floor || last.value.startsWith('---') === false)
    return undefined;

  const lines: string[] = [];
  for (let i = cursor - 1; i >= 0; i--) {
    const comment = comments[i];
    if (comment === undefined || rangeStartOffset(comment.range) < floor || comment.value.startsWith('---') === false)
      break;
    lines.push(comment.value);
  }

  return parseDocComment(lines.reverse().join('\n'));
};

/** Parses Luau source code into an Abstract Syntax Tree (AST). */
export const parse = (source: string): ParseResult => {
  const lexed = lexFlat(source);
  const lastIndex = (lexed.tokenCount - 1) * 3;
  const state: ParserState = {
    source,
    'tokens': lexed.tokens,
    lastIndex,
    'lines': lexed.lines,
    'comments': lexed.comments,
    'hasDocComments': lexed.hasDocComments,
    'initialFloor': 0,
    'errors': [],
    'cursor': 0,
    'commentCursor': 0,
    'pendingDocComment': undefined,
  };
  let body: Statement[] | undefined;

  while (isAtEnd(state) === false) {
    while (check(state, TokenKind.Semicolon)) advanceSlot(state);

    if (isAtEnd(state)) break;

    (body ??= []).push(parseStatement(state));
  }

  const startOffset = lexed.tokens[1] ?? 0;
  const endOffset = lexed.tokens[lastIndex + 2] ?? startOffset;

  const ast: Chunk = {
    'kind': 'Chunk',
    'body': body ?? EMPTY,
    'comments': lexed.comments,
    'range': createRange(state, startOffset, endOffset),
  };

  return {
    ast,
    'errors': state.errors,
  };
};

/** Incrementally parses Luau source starting from `fromOffset`, reusing validated prefix statements and comments. */
export const parseFromOffset = (
  source: string,
  fromOffset: number,
  prevLines: SourceLineIndex,
  prefixBody: ReadonlyArray<Statement>,
  prefixComments: ReadonlyArray<Comment>,
  chunkStartOffset: number,
  prefixEndOffset = 0,
): ParseResult => {
  const lexed = lexFlat(source, fromOffset, prevLines);
  const comments = prefixComments.length === 0 ? lexed.comments : [...prefixComments, ...lexed.comments];
  const lastIndex = (lexed.tokenCount - 1) * 3;
  const state: ParserState = {
    source,
    'tokens': lexed.tokens,
    lastIndex,
    'lines': lexed.lines,
    comments,
    'hasDocComments': lexed.hasDocComments,
    'initialFloor': prefixEndOffset,
    'errors': [],
    'cursor': 0,
    'commentCursor': prefixComments.length,
    'pendingDocComment': undefined,
  };

  let tailBody: Statement[] | undefined;

  while (isAtEnd(state) === false) {
    while (check(state, TokenKind.Semicolon)) advanceSlot(state);

    if (isAtEnd(state)) break;

    (tailBody ??= []).push(parseStatement(state));
  }

  const body: ReadonlyArray<Statement> =
    prefixBody.length === 0 ? (tailBody ?? EMPTY) : tailBody === undefined ? prefixBody : [...prefixBody, ...tailBody];
  const startOffset = prefixBody.length > 0 ? chunkStartOffset : (lexed.tokens[1] ?? 0);
  const endOffset = lexed.tokens[lastIndex + 2] ?? startOffset;

  const ast: Chunk = {
    'kind': 'Chunk',
    body,
    comments,
    'range': createRange(state, startOffset, endOffset),
  };

  return {
    ast,
    'errors': state.errors,
  };
};
