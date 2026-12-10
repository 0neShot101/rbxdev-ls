import { SemanticTokenModifiers, SemanticTokensBuilder, SemanticTokenTypes } from 'vscode-languageserver';

import { SourceRange } from '@parser/range';

import type { Chunk, Expression, Identifier, NodeRange, Statement, TypeAnnotation } from '@typings/ast';
import type { TokenInfo } from '@typings/handlers';
import type { DocumentManager } from '@typings/lsp';
import type {
  Connection,
  SemanticTokens,
  SemanticTokensLegend,
  SemanticTokensParams,
  SemanticTokensRangeParams,
} from 'vscode-languageserver';

const TOKEN_TYPES = [
  SemanticTokenTypes.namespace,
  SemanticTokenTypes.type,
  SemanticTokenTypes.class,
  SemanticTokenTypes.enum,
  SemanticTokenTypes.enumMember,
  SemanticTokenTypes.function,
  SemanticTokenTypes.method,
  SemanticTokenTypes.parameter,
  SemanticTokenTypes.variable,
  SemanticTokenTypes.property,
  SemanticTokenTypes.keyword,
  SemanticTokenTypes.string,
  SemanticTokenTypes.number,
  SemanticTokenTypes.operator,
  SemanticTokenTypes.comment,
];

const TOKEN_MODIFIERS = [
  SemanticTokenModifiers.declaration,
  SemanticTokenModifiers.definition,
  SemanticTokenModifiers.readonly,
  SemanticTokenModifiers.deprecated,
  SemanticTokenModifiers.modification,
  SemanticTokenModifiers.documentation,
  SemanticTokenModifiers.defaultLibrary,
];

/** The semantic token legend mapping token types and modifiers to their numeric indices. */
export const semanticTokensLegend: SemanticTokensLegend = {
  'tokenTypes': TOKEN_TYPES,
  'tokenModifiers': TOKEN_MODIFIERS,
};

const TOKEN_TYPE_TYPE = 1;
const TOKEN_TYPE_CLASS = 2;
const TOKEN_TYPE_ENUM = 3;
const TOKEN_TYPE_ENUM_MEMBER = 4;
const TOKEN_TYPE_FUNCTION = 5;
const TOKEN_TYPE_METHOD = 6;
const TOKEN_TYPE_PARAMETER = 7;
const TOKEN_TYPE_VARIABLE = 8;
const TOKEN_TYPE_PROPERTY = 9;
const TOKEN_TYPE_KEYWORD = 10;

const MOD_DECLARATION = 1 << 0;
const MOD_DEFAULT_LIBRARY = 1 << 6;

const BUILTIN_GLOBALS = new Set([
  'print',
  'warn',
  'error',
  'assert',
  'type',
  'typeof',
  'tostring',
  'tonumber',
  'select',
  'next',
  'pairs',
  'ipairs',
  'rawget',
  'rawset',
  'rawequal',
  'rawlen',
  'setmetatable',
  'getmetatable',
  'pcall',
  'xpcall',
  'require',
  'loadstring',
  'newproxy',
  'unpack',
  'gcinfo',
  'collectgarbage',
  'game',
  'workspace',
  'script',
  'plugin',
  'shared',
  '_G',
  'Enum',
  'Instance',
  'Vector3',
  'Vector2',
  'CFrame',
  'Color3',
  'UDim',
  'UDim2',
  'Rect',
  'Ray',
  'BrickColor',
  'TweenInfo',
  'NumberRange',
  'NumberSequence',
  'ColorSequence',
  'Region3',
  'Axes',
  'Faces',
  'PhysicalProperties',
  'Random',
  'DateTime',
  'task',
  'debug',
  'math',
  'string',
  'table',
  'coroutine',
  'bit32',
  'utf8',
  'buffer',
  'os',
  'tick',
  'time',
  'elapsedTime',
  'wait',
  'delay',
  'spawn',
]);

const ROBLOX_CLASSES = new Set([
  'Instance',
  'Part',
  'Model',
  'Humanoid',
  'Player',
  'Players',
  'Workspace',
  'ReplicatedStorage',
  'ServerStorage',
  'ServerScriptService',
  'StarterGui',
  'StarterPlayer',
  'StarterPack',
  'Teams',
  'Lighting',
  'SoundService',
  'RunService',
  'UserInputService',
  'TweenService',
  'DataStoreService',
  'HttpService',
  'MarketplaceService',
  'TextService',
  'PathfindingService',
  'CollectionService',
  'Debris',
  'PhysicsService',
  'ContextActionService',
  'GuiService',
  'MessagingService',
  'MemoryStoreService',
  'PolicyService',
  'SocialService',
  'TeleportService',
  'ProximityPromptService',
  'Chat',
  'BasePart',
  'MeshPart',
  'UnionOperation',
  'WedgePart',
  'SpawnLocation',
  'Frame',
  'TextLabel',
  'TextButton',
  'TextBox',
  'ImageLabel',
  'ImageButton',
  'ScrollingFrame',
  'ViewportFrame',
  'ScreenGui',
  'SurfaceGui',
  'BillboardGui',
  'Sound',
  'Animation',
  'AnimationTrack',
  'Animator',
  'Tool',
  'Accessory',
  'RemoteEvent',
  'RemoteFunction',
  'BindableEvent',
  'BindableFunction',
  'Folder',
  'Configuration',
  'Camera',
  'Attachment',
  'Beam',
  'Trail',
  'ParticleEmitter',
  'PointLight',
  'SpotLight',
  'SurfaceLight',
  'Highlight',
]);

/**
 * Collects semantic tokens from the AST for enhanced syntax highlighting.
 * @param chunk - The parsed AST chunk to scan.
 * @returns An array of token info objects with type, modifier, and position.
 */
export const collectSemanticTokens = (chunk: Chunk): TokenInfo[] => {
  const tokens: TokenInfo[] = [];
  const lines = chunk.range instanceof SourceRange ? chunk.range.lines : undefined;
  const parameterNames = new Set<string>();
  const localVariables = new Set<string>();
  const localFunctions = new Set<string>();
  let unsortedCount = 0;
  let prevLine = -1;
  let prevChar = -1;

  const addToken = (range: NodeRange, length: number, tokenType: number, modifiers = 0): void => {
    let line: number;
    let character: number;
    if (lines !== undefined && range instanceof SourceRange) {
      const offset = range.startOffset;
      line = lines.lineAt(offset) - 1;
      character = offset - (lines.starts[line] ?? 0);
    } else {
      const start = range.start;
      line = start.line - 1;
      character = start.column - 1;
    }
    if (line < prevLine || (line === prevLine && character < prevChar)) unsortedCount++;
    prevLine = line;
    prevChar = character;
    tokens.push({ line, character, length, tokenType, modifiers });
  };

  const classifyIdentifier = (ident: Identifier, isDeclaration: boolean): void => {
    const name = ident.name;
    let tokenType = TOKEN_TYPE_VARIABLE;
    let modifiers = isDeclaration ? MOD_DECLARATION : 0;

    if (parameterNames.has(name)) tokenType = TOKEN_TYPE_PARAMETER;
    else if (localFunctions.has(name)) tokenType = TOKEN_TYPE_FUNCTION;
    else if (BUILTIN_GLOBALS.has(name)) modifiers |= MOD_DEFAULT_LIBRARY;
    else if (ROBLOX_CLASSES.has(name)) {
      tokenType = TOKEN_TYPE_CLASS;
      modifiers |= MOD_DEFAULT_LIBRARY;
    } else if (name === 'Enum') {
      tokenType = TOKEN_TYPE_ENUM;
      modifiers |= MOD_DEFAULT_LIBRARY;
    }

    addToken(ident.range, name.length, tokenType, modifiers);
  };

  const handleIdentifier = (ident: Identifier): void => {
    if (localVariables.has(ident.name) || localFunctions.has(ident.name)) return;
    classifyIdentifier(ident, false);
  };

  const walkType = (type: TypeAnnotation): void => {
    switch (type.kind) {
      case 'TypeReference':
        if (ROBLOX_CLASSES.has(type.name))
          addToken(type.range, type.name.length, TOKEN_TYPE_CLASS, MOD_DEFAULT_LIBRARY);
        else addToken(type.range, type.name.length, TOKEN_TYPE_TYPE, 0);
        if (type.typeArgs !== undefined) for (const arg of type.typeArgs) walkType(arg);
        break;

      case 'FunctionType':
        if (type.thisType !== undefined) walkType(type.thisType);
        for (const param of type.params) walkType(param.type);
        walkType(type.returnType);
        break;

      case 'TableType':
        for (const prop of type.properties) walkType(prop.type);
        if (type.indexer !== undefined) {
          walkType(type.indexer.keyType);
          walkType(type.indexer.valueType);
        }
        break;

      case 'UnionType':
      case 'IntersectionType':
        for (const t of type.types) walkType(t);
        break;

      case 'OptionalType':
      case 'VariadicType':
      case 'ParenthesizedType':
        walkType(type.type);
        break;

      case 'TypeofType':
        walkExpression(type.expression);
        break;
    }
  };

  const walkExpression = (expr: Expression): void => {
    switch (expr.kind) {
      case 'Identifier':
        handleIdentifier(expr);
        break;

      case 'FunctionExpression':
        for (const param of expr.params) {
          if (param.name !== undefined) handleIdentifier(param.name);
          if (param.type !== undefined) walkType(param.type);
        }
        if (expr.returnType !== undefined) walkType(expr.returnType);
        for (const stmt of expr.body) walkStatement(stmt);
        break;

      case 'TableExpression':
        for (const field of expr.fields)
          switch (field.kind) {
            case 'TableFieldKey':
              handleIdentifier(field.key);
              walkExpression(field.value);
              break;
            case 'TableFieldIndex':
              walkExpression(field.index);
              walkExpression(field.value);
              break;
            case 'TableFieldValue':
              walkExpression(field.value);
              break;
          }
        break;

      case 'BinaryExpression':
        walkExpression(expr.left);
        walkExpression(expr.right);
        break;

      case 'UnaryExpression':
        walkExpression(expr.operand);
        break;

      case 'CallExpression':
        if (expr.callee.kind === 'Identifier') {
          const name = expr.callee.name;
          addToken(
            expr.callee.range,
            name.length,
            TOKEN_TYPE_FUNCTION,
            BUILTIN_GLOBALS.has(name) ? MOD_DEFAULT_LIBRARY : 0,
          );
        } else walkExpression(expr.callee);
        for (const arg of expr.args) walkExpression(arg);
        break;

      case 'MethodCallExpression':
        addToken(expr.method.range, expr.method.name.length, TOKEN_TYPE_METHOD);
        walkExpression(expr.object);
        for (const arg of expr.args) walkExpression(arg);
        break;

      case 'IndexExpression':
        walkExpression(expr.object);
        walkExpression(expr.index);
        break;

      case 'MemberExpression': {
        const propName = expr.property.name;
        if (expr.object.kind === 'Identifier' && expr.object.name === 'Enum')
          addToken(expr.property.range, propName.length, TOKEN_TYPE_ENUM);
        else if (
          expr.object.kind === 'MemberExpression' &&
          expr.object.object.kind === 'Identifier' &&
          expr.object.object.name === 'Enum'
        )
          addToken(expr.property.range, propName.length, TOKEN_TYPE_ENUM_MEMBER);
        else addToken(expr.property.range, propName.length, TOKEN_TYPE_PROPERTY);
        walkExpression(expr.object);
        break;
      }

      case 'IfExpression':
        walkExpression(expr.condition);
        walkExpression(expr.thenExpr);
        for (const clause of expr.elseifExprs) {
          walkExpression(clause.condition);
          walkExpression(clause.thenExpr);
        }
        walkExpression(expr.elseExpr);
        break;

      case 'TypeCastExpression':
        walkExpression(expr.expression);
        walkType(expr.type);
        break;

      case 'InterpolatedString':
        for (const part of expr.parts) if (part.kind === 'InterpolatedExpression') walkExpression(part.expression);
        break;

      case 'ParenthesizedExpression':
        walkExpression(expr.expression);
        break;
    }
  };

  const walkStatement = (stmt: Statement): void => {
    switch (stmt.kind) {
      case 'LocalDeclaration':
        if (stmt.isConst) addToken(stmt.range, 5, TOKEN_TYPE_KEYWORD);
        for (const name of stmt.names) {
          localVariables.add(name.name);
          classifyIdentifier(name, true);
        }
        for (const type of stmt.types) if (type !== undefined) walkType(type);
        for (const value of stmt.values) walkExpression(value);
        break;

      case 'LocalFunction':
        if (stmt.isConst) addToken(stmt.range, 5, TOKEN_TYPE_KEYWORD);
        localFunctions.add(stmt.name.name);
        addToken(stmt.name.range, stmt.name.name.length, TOKEN_TYPE_FUNCTION, MOD_DECLARATION);
        for (const param of stmt.func.params)
          if (param.name !== undefined) {
            parameterNames.add(param.name.name);
            addToken(param.name.range, param.name.name.length, TOKEN_TYPE_PARAMETER, MOD_DECLARATION);
          }
        walkExpression(stmt.func);
        break;

      case 'FunctionDeclaration':
        addToken(stmt.name.base.range, stmt.name.base.name.length, TOKEN_TYPE_FUNCTION, MOD_DECLARATION);
        for (const part of stmt.name.path) addToken(part.range, part.name.length, TOKEN_TYPE_PROPERTY);
        if (stmt.name.method !== undefined)
          addToken(stmt.name.method.range, stmt.name.method.name.length, TOKEN_TYPE_METHOD, MOD_DECLARATION);
        for (const param of stmt.func.params)
          if (param.name !== undefined) {
            parameterNames.add(param.name.name);
            addToken(param.name.range, param.name.name.length, TOKEN_TYPE_PARAMETER, MOD_DECLARATION);
          }
        walkExpression(stmt.func);
        break;

      case 'Assignment':
        for (const target of stmt.targets) walkExpression(target);
        for (const value of stmt.values) walkExpression(value);
        break;

      case 'CompoundAssignment':
        walkExpression(stmt.target);
        walkExpression(stmt.value);
        break;

      case 'IfStatement':
        walkExpression(stmt.condition);
        for (const s of stmt.thenBody) walkStatement(s);
        for (const clause of stmt.elseifClauses) {
          walkExpression(clause.condition);
          for (const s of clause.body) walkStatement(s);
        }
        if (stmt.elseBody !== undefined) for (const s of stmt.elseBody) walkStatement(s);
        break;

      case 'WhileStatement':
        walkExpression(stmt.condition);
        for (const s of stmt.body) walkStatement(s);
        break;

      case 'RepeatStatement':
        for (const s of stmt.body) walkStatement(s);
        walkExpression(stmt.condition);
        break;

      case 'ForNumeric':
        addToken(stmt.variable.range, stmt.variable.name.length, TOKEN_TYPE_VARIABLE, MOD_DECLARATION);
        walkExpression(stmt.start);
        walkExpression(stmt.end);
        if (stmt.step !== undefined) walkExpression(stmt.step);
        for (const s of stmt.body) walkStatement(s);
        break;

      case 'ForGeneric':
        for (const v of stmt.variables) addToken(v.range, v.name.length, TOKEN_TYPE_VARIABLE, MOD_DECLARATION);
        for (const iter of stmt.iterators) walkExpression(iter);
        for (const s of stmt.body) walkStatement(s);
        break;

      case 'DoStatement':
        for (const s of stmt.body) walkStatement(s);
        break;

      case 'ReturnStatement':
        for (const value of stmt.values) walkExpression(value);
        break;

      case 'TypeAlias':
        addToken(stmt.name.range, stmt.name.name.length, TOKEN_TYPE_TYPE, MOD_DECLARATION);
        walkType(stmt.type);
        break;

      case 'ExportStatement':
        walkStatement(stmt.declaration);
        break;

      case 'CallStatement':
        walkExpression(stmt.expression);
        break;
    }
  };

  for (const stmt of chunk.body) walkStatement(stmt);

  if (unsortedCount > 0)
    tokens.sort((a, b) => {
      if (a.line !== b.line) return a.line - b.line;
      return a.character - b.character;
    });

  const uniqueTokens: TokenInfo[] = [];
  let lastLine = -1;
  let lastChar = -1;

  for (const token of tokens)
    if (token.line !== lastLine || token.character !== lastChar) {
      uniqueTokens.push(token);
      lastLine = token.line;
      lastChar = token.character;
    }

  return uniqueTokens;
};

const buildSemanticTokens = (tokenInfos: TokenInfo[]): SemanticTokens => {
  const builder = new SemanticTokensBuilder();

  for (const token of tokenInfos)
    builder.push(token.line, token.character, token.length, token.tokenType, token.modifiers);

  return builder.build();
};

const tokenCache = new WeakMap<Chunk, TokenInfo[]>();
const encodedTokenCache = new WeakMap<Chunk, SemanticTokens>();

const cachedSemanticTokens = (ast: Chunk): TokenInfo[] => {
  const cached = tokenCache.get(ast);
  if (cached !== undefined) return cached;

  const tokens = collectSemanticTokens(ast);
  tokenCache.set(ast, tokens);
  return tokens;
};

const cachedEncodedSemanticTokens = (ast: Chunk): SemanticTokens => {
  const cached = encodedTokenCache.get(ast);
  if (cached !== undefined) return cached;

  const encoded = buildSemanticTokens(cachedSemanticTokens(ast));
  encodedTokenCache.set(ast, encoded);
  return encoded;
};

/** Provides enhanced syntax highlighting by classifying tokens based on their semantic meaning. */
export const setupSemanticTokensHandler = (connection: Connection, documentManager: DocumentManager): void => {
  connection.languages.semanticTokens.on((params: SemanticTokensParams): SemanticTokens => {
    const document = documentManager.getDocument(params.textDocument.uri);
    if (document === undefined || document.ast === undefined) return { 'data': [] };

    return cachedEncodedSemanticTokens(document.ast);
  });

  connection.languages.semanticTokens.onRange((params: SemanticTokensRangeParams): SemanticTokens => {
    const document = documentManager.getDocument(params.textDocument.uri);
    if (document === undefined || document.ast === undefined) return { 'data': [] };

    const allTokens = cachedSemanticTokens(document.ast);
    const startLine = params.range.start.line;
    const endLine = params.range.end.line;

    let low = 0;
    let high = allTokens.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const item = allTokens[mid];
      if (item !== undefined && item.line < startLine) low = mid + 1;
      else high = mid;
    }

    const builder = new SemanticTokensBuilder();
    for (let i = low; i < allTokens.length; i++) {
      const token = allTokens[i];
      if (token === undefined || token.line > endLine) break;
      builder.push(token.line, token.character, token.length, token.tokenType, token.modifiers);
    }
    return builder.build();
  });
};
