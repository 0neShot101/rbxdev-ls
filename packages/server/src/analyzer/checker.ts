import { COMMON_CHILDREN } from '@definitions/commonChildren';
import { buildGlobalEnvironment } from '@definitions/globals';
import { EMPTY_IGNORE_STATE, isLineIgnored, parseIgnoreDirectives } from '@analyzer/ignoreDirectives';
import { createOverlayMap } from '@analyzer/overlayMap';
import { commonType, isAssignable, isSubtype } from '@analyzer/subtyping';
import {
  AnyType,
  BooleanType,
  EMPTY_PROPERTIES,
  FalseLiteral,
  NeverType,
  NilType,
  NumberType,
  StringType,
  TrueLiteral,
  createArrayType,
  createBooleanLiteral,
  createErrorType,
  createFunctionType,
  createNumberLiteral,
  createStringLiteral,
  createTableType,
  createUnionType,
  resolveType,
  typeToString,
} from '@analyzer/values';
import {
  chunkLineCount,
  emptyRangeAtEnd,
  rangeEndLine,
  rangeEndPosition,
  rangeStartLine,
  rangeStartPosition,
  spanRanges,
} from '@parser/range';
import type {
  Assignment,
  BinaryExpression,
  CallExpression,
  Chunk,
  CompoundAssignment,
  Expression,
  ForGeneric,
  ForNumeric,
  FunctionDeclaration,
  FunctionExpression,
  Identifier,
  IfStatement,
  IndexExpression,
  LocalDeclaration,
  LocalFunction,
  MemberExpression,
  MethodCallExpression,
  NodeRange,
  RepeatStatement,
  ReturnStatement,
  Statement,
  TableExpression,
  TypeAlias,
  TypeAnnotation,
  UnaryExpression,
  WhileStatement,
} from '@typings/ast';
import type { DocComment, TokenPosition } from '@typings/parser';
import type {
  ClassMethod,
  ClassProperty,
  ClassType,
  FunctionParam,
  FunctionType,
  LuauType,
  PropertyType,
  TableType,
  TypeParameterDef,
} from '@typings/types';
import type {
  CheckerJournalRecorder,
  CheckerOptions,
  CheckerState,
  DiagnosticTag,
  RequiredModule,
  TypeCheckResult,
  TypeDiagnostic,
  TypeNarrowing,
} from '@typings/checker';
import type { GlobalEnvironment } from '@typings/definitions';
import type { Scope, ScopeKind, Symbol, SymbolKind, TypeEnvironment } from '@typings/environment';
import type { SubtypeContext, TypeCheckMode } from '@typings/subtyping';

let standaloneGlobals: GlobalEnvironment | undefined;

const getStandaloneGlobals = (): GlobalEnvironment => {
  standaloneGlobals ??= buildGlobalEnvironment({ 'roblox': undefined, 'sunc': undefined });
  return standaloneGlobals;
};
const covariantStrict: SubtypeContext = { 'mode': 'strict', 'variance': 'covariant' };
const covariantNonstrict: SubtypeContext = { 'mode': 'nonstrict', 'variance': 'covariant' };
const covariantNocheck: SubtypeContext = { 'mode': 'nocheck', 'variance': 'covariant' };

const getCovariantContext = (mode: TypeCheckMode): SubtypeContext => {
  if (mode === 'strict') return covariantStrict;
  return mode === 'nonstrict' ? covariantNonstrict : covariantNocheck;
};

const COMPOUND_NUMERIC_OPS = {
  '+=': true,
  '-=': true,
  '*=': true,
  '/=': true,
  '//=': true,
  '%=': true,
  '^=': true,
} satisfies Record<string, true>;

const EMPTY_SCOPE_SYMBOLS = new Map<string, Symbol>();
const EMPTY_SCOPE_TYPES = new Map<string, LuauType>();
const STRING_OR_NUMBER_TYPE = createUnionType([StringType, NumberType]);
let checkerScopeId = 1;

const pushScope = (state: CheckerState, kind: ScopeKind = 'Block', range?: NodeRange): Scope => {
  const scope: Scope = {
    'id': checkerScopeId++,
    'parent': state.env.currentScope,
    'symbols': EMPTY_SCOPE_SYMBOLS,
    'types': EMPTY_SCOPE_TYPES,
    kind,
    range,
  };
  state.env.currentScope = scope;
  state.scopeMarks.push(state.symbolTrailSlots.length);
  state.typeMarks.push(state.typeTrailNames.length);
  if (kind === 'Function') {
    state.loopDepthStack.push(state.loopDepth);
    state.loopDepth = 0;
  } else if (kind === 'Loop') state.loopDepth++;
  return scope;
};

const popScope = (state: CheckerState): Scope => {
  const oldScope = state.env.currentScope;
  if (oldScope.parent === undefined) throw new Error('Cannot exit global scope');
  state.env.currentScope = oldScope.parent;

  if (state.narrowedScopeCount > 0 && state.narrowings?.delete(oldScope) === true) state.narrowedScopeCount--;

  const mark = state.scopeMarks.pop() ?? 0;
  const { symbolTrailSlots, symbolTrailPrevSym, symbolTrailPrevScope } = state;
  while (symbolTrailSlots.length > mark) {
    const slot = symbolTrailSlots.pop();
    const prevSym = symbolTrailPrevSym.pop();
    const prevScope = symbolTrailPrevScope.pop();
    if (slot === undefined) continue;
    slot.symbol = prevSym;
    slot.scope = prevScope;
  }

  const typeMark = state.typeMarks.pop() ?? 0;
  const { activeTypes, typeTrailNames, typeTrailPrev } = state;
  if (activeTypes !== undefined)
    while (typeTrailNames.length > typeMark) {
      const name = typeTrailNames.pop();
      const prevType = typeTrailPrev.pop();
      if (name === undefined) continue;
      if (prevType === undefined) activeTypes.delete(name);
      else activeTypes.set(name, prevType);
    }

  if (oldScope.kind === 'Function') state.loopDepth = state.loopDepthStack.pop() ?? 0;
  else if (oldScope.kind === 'Loop') state.loopDepth--;

  return oldScope;
};

const defineStateSymbol = (
  state: CheckerState,
  name: string,
  type: LuauType,
  kind: SymbolKind,
  mutable = true,
  docComment?: DocComment,
  declaration?: NodeRange,
  visibleFrom?: TokenPosition,
  bindingScope?: Scope,
): Symbol => {
  const symbol: Symbol = {
    name,
    type,
    kind,
    mutable,
    'declarationLocation': undefined,
    docComment,
  };
  const scope = state.env.currentScope;
  const isGlobalScope = scope === state.env.globalScope;
  let slot = state.activeSlots.get(name);
  if (slot === undefined) {
    slot = { symbol, scope };
    state.activeSlots.set(name, slot);
    if (isGlobalScope) {
      scope.symbols.set(name, symbol);
      if (state.journal !== undefined) {
        state.journal.globalSymNames.push(name);
        state.journal.globalSymValues.push(symbol);
      }
    } else {
      state.symbolTrailSlots.push(slot);
      state.symbolTrailPrevSym.push(undefined);
      state.symbolTrailPrevScope.push(undefined);
    }
  } else {
    if (isGlobalScope) {
      scope.symbols.set(name, symbol);
      if (state.journal !== undefined) {
        state.journal.globalSymNames.push(name);
        state.journal.globalSymValues.push(symbol);
      }
    } else if (slot.scope !== scope) {
      state.symbolTrailSlots.push(slot);
      state.symbolTrailPrevSym.push(slot.symbol);
      state.symbolTrailPrevScope.push(slot.scope);
    }
    slot.symbol = symbol;
    slot.scope = scope;
  }

  if (declaration !== undefined && visibleFrom !== undefined && state.env.localBindings !== undefined)
    state.env.localBindings.push({
      declaration,
      visibleFrom,
      symbol,
      'scope': bindingScope ?? scope,
    });

  return symbol;
};

const lookupStateSymbol = (state: CheckerState, name: string): Symbol | undefined =>
  state.activeSlots.get(name)?.symbol ?? state.baseGlobalSymbols.get(name);

const defineStateTypeAlias = (state: CheckerState, name: string, type: LuauType): void => {
  const scope = state.env.currentScope;
  const activeTypes = (state.activeTypes ??= new Map());
  if (scope === state.env.globalScope) {
    scope.types.set(name, type);
    activeTypes.set(name, type);
    if (state.journal !== undefined) {
      state.journal.globalTypeNames.push(name);
      state.journal.globalTypeValues.push(type);
    }
  } else {
    state.typeTrailNames.push(name);
    state.typeTrailPrev.push(activeTypes.get(name));
    activeTypes.set(name, type);
  }
};

const lookupStateTypeAlias = (state: CheckerState, name: string): LuauType | undefined =>
  state.activeTypes?.get(name) ?? state.baseGlobalTypes.get(name);

const createCheckerState = (options: CheckerOptions = {}): CheckerState => {
  const mode = options.mode ?? 'strict';
  const globals = options.globals ?? getStandaloneGlobals();
  const baseGlobalSymbols = globals.env.globalScope.symbols;
  const baseGlobalTypes = globals.env.globalScope.types;
  const symbols = createOverlayMap(baseGlobalSymbols);
  const types = createOverlayMap(baseGlobalTypes);
  let activeTypes: Map<string, LuauType> | undefined;

  let dataTypes: ReadonlyMap<string, LuauType> = globals.robloxDataTypes;
  if (options.dataTypes !== undefined) {
    const mergedDataTypes = new Map(globals.robloxDataTypes);
    activeTypes = new Map();
    for (const [name, type] of options.dataTypes) {
      mergedDataTypes.set(name, type);
      types.set(name, type);
      activeTypes.set(name, type);
    }
    dataTypes = mergedDataTypes;
  }

  let classes = globals.env.classes;
  if (options.classes !== undefined) {
    classes = new Map(globals.env.classes);
    for (const [name, classType] of options.classes) classes.set(name, classType);
  }

  const globalScope: Scope = {
    'id': 0,
    'parent': undefined,
    symbols,
    types,
    'kind': 'Global',
    'range': undefined,
  };
  const env: TypeEnvironment = {
    mode,
    globalScope,
    'currentScope': globalScope,
    classes,
    'enums': globals.env.enums,
    'localBindings': [],
  };
  const ignoreState = options.ignoreState ?? EMPTY_IGNORE_STATE;

  return {
    env,
    dataTypes,
    'diagnostics': [],
    ignoreState,
    'returnType': undefined,
    'isVariadic': false,
    'narrowings': undefined,
    'narrowedScopeCount': 0,
    'branchWrites': undefined,
    'allSymbols': new Map(),
    'requireResolver': options.requireResolver,
    'modules': undefined,
    'exportedTypes': undefined,
    baseGlobalSymbols,
    'activeSlots': new Map(),
    'symbolTrailSlots': [],
    'symbolTrailPrevSym': [],
    'symbolTrailPrevScope': [],
    'scopeMarks': [],
    baseGlobalTypes,
    activeTypes,
    'typeTrailNames': [],
    'typeTrailPrev': [],
    'typeMarks': [],
    'loopDepth': 0,
    'loopDepthStack': [],
    'journal': undefined,
  };
};

const resolveObjectType = (state: CheckerState, type: LuauType): LuauType => {
  const resolved = resolveType(type, state.env.classes);
  return resolved.kind === 'TypeReference' ? (state.dataTypes.get(resolved.name) ?? resolved) : resolved;
};

const shouldReportDiagnostic = (state: CheckerState, range: NodeRange): boolean =>
  state.ignoreState.ignoredLines.size === 0 || isLineIgnored(state.ignoreState, rangeStartLine(range)) === false;

const addDiagnostic = (
  state: CheckerState,
  message: string,
  range: NodeRange,
  severity: 'error' | 'warning' | 'info' = 'error',
  code = 'E000',
  tags?: ReadonlyArray<DiagnosticTag>,
): void => {
  if (state.ignoreState.ignoredLines.size > 0 && isLineIgnored(state.ignoreState, rangeStartLine(range))) return;
  const diagnostic: TypeDiagnostic =
    tags === undefined ? { message, range, severity, code } : { message, range, severity, code, tags };

  state.diagnostics.push(diagnostic);
};

const trackSymbol = (state: CheckerState, name: string, type: LuauType): void => {
  state.allSymbols.set(name, type);
  if (state.journal !== undefined) {
    state.journal.allSymNames.push(name);
    state.journal.allSymTypes.push(type);
  }
};
const widenTypeForMutableVariable = (type: LuauType): LuauType => {
  if (type.kind === 'Literal')
    switch (type.baseType) {
      case 'boolean':
        return BooleanType;
      case 'number':
        return NumberType;
      case 'string':
        return StringType;
    }

  if (type.kind === 'Primitive' && type.name === 'nil') return AnyType;

  return type;
};

const stripNilFromType = (type: LuauType): LuauType => {
  if (type.kind === 'Union') {
    if (type.types.some(t => t.kind === 'Primitive' && t.name === 'nil') === false) return type;
    return createUnionType(type.types.filter(t => t.kind !== 'Primitive' || t.name !== 'nil'));
  }
  if (type.kind === 'Optional') return type.type;
  if (type.kind === 'Primitive' && type.name === 'nil') return NeverType;
  return type;
};

const unionOf = (left: LuauType, right: LuauType): LuauType => {
  if (left === right || right.kind === 'Never') return left;
  if (left.kind === 'Never') return right;
  return createUnionType([left, right]);
};

const selectByTruthiness = (type: LuauType, truthy: boolean): LuauType => {
  switch (type.kind) {
    case 'Primitive':
      if (type.name === 'boolean') return truthy ? TrueLiteral : FalseLiteral;
      return (type.name !== 'nil') === truthy ? type : NeverType;
    case 'Literal':
      return (type.value !== false) === truthy ? type : NeverType;
    case 'Optional': {
      const selected = selectByTruthiness(type.type, truthy);
      return truthy ? selected : unionOf(selected, NilType);
    }
    case 'Union': {
      let selected: LuauType[] | undefined;
      let i = 0;
      for (const member of type.types) {
        const result = selectByTruthiness(member, truthy);
        if (result !== member) selected ??= type.types.slice(0, i);
        if (result.kind !== 'Never') selected?.push(result);
        i++;
      }
      return selected === undefined ? type : createUnionType(selected);
    }
    case 'Table':
    case 'Function':
    case 'Class':
    case 'Enum':
      return truthy ? type : NeverType;
    default:
      return type;
  }
};

const refinedType = (state: CheckerState, symbol: Symbol): LuauType => {
  if (state.narrowedScopeCount > 0 && state.narrowings !== undefined)
    for (let scope: Scope | undefined = state.env.currentScope; scope !== undefined; scope = scope.parent) {
      const narrowed = state.narrowings.get(scope)?.get(symbol);
      if (narrowed !== undefined) return narrowed;
      if (scope.kind === 'Function') break;
    }
  return symbol.type;
};

const narrowNonNil = (state: CheckerState, left: Expression, right: Expression): TypeNarrowing | undefined => {
  const id = right.kind === 'NilLiteral' ? left : left.kind === 'NilLiteral' ? right : undefined;
  if (id?.kind !== 'Identifier') return undefined;
  const symbol = lookupStateSymbol(state, id.name);
  if (symbol === undefined) return undefined;
  const type = refinedType(state, symbol);
  const narrowedType = stripNilFromType(type);
  return narrowedType === type ? undefined : { symbol, narrowedType };
};

const extractNarrowing = (state: CheckerState, condition: Expression): TypeNarrowing | undefined => {
  if (condition.kind === 'ParenthesizedExpression') return extractNarrowing(state, condition.expression);

  if (condition.kind === 'MethodCallExpression') {
    if (condition.method.name !== 'IsA') return undefined;
    const [firstArg] = condition.args;
    if (firstArg === undefined) return undefined;
    if (firstArg.kind !== 'StringLiteral') return undefined;

    const className = firstArg.value;
    const classType = state.env.classes.get(className);
    if (classType === undefined) return undefined;

    if (condition.object.kind !== 'Identifier') return undefined;
    const symbol = lookupStateSymbol(state, condition.object.name);
    return symbol === undefined ? undefined : { symbol, 'narrowedType': classType };
  }

  if (condition.kind === 'BinaryExpression' && condition.operator === '~=')
    return narrowNonNil(state, condition.left, condition.right);

  if (condition.kind === 'BinaryExpression' && condition.operator === '==') {
    const typeofNarrowing = extractTypeofNarrowing(state, condition.left, condition.right);
    if (typeofNarrowing !== undefined) return typeofNarrowing;
    const reverseNarrowing = extractTypeofNarrowing(state, condition.right, condition.left);
    if (reverseNarrowing !== undefined) return reverseNarrowing;
  }

  if (condition.kind === 'Identifier') {
    const symbol = lookupStateSymbol(state, condition.name);
    if (symbol !== undefined) {
      const type = refinedType(state, symbol);
      const narrowedType = selectByTruthiness(type, true);
      if (narrowedType !== type) return { symbol, narrowedType };
    }
  }

  if (condition.kind === 'BinaryExpression' && condition.operator === 'and') {
    const rightNarrowing = extractNarrowing(state, condition.right);
    if (rightNarrowing !== undefined) return rightNarrowing;

    const leftNarrowing = extractNarrowing(state, condition.left);
    if (leftNarrowing !== undefined) return leftNarrowing;
  }

  return undefined;
};

const extractTypeofNarrowing = (
  state: CheckerState,
  callSide: Expression,
  litSide: Expression,
): TypeNarrowing | undefined => {
  if (callSide.kind !== 'CallExpression') return undefined;
  if (callSide.callee.kind !== 'Identifier' || callSide.callee.name !== 'type') return undefined;
  if (litSide.kind !== 'StringLiteral') return undefined;

  const [arg] = callSide.args;
  if (arg === undefined) return undefined;
  if (arg.kind !== 'Identifier') return undefined;
  const symbol = lookupStateSymbol(state, arg.name);
  if (symbol === undefined) return undefined;

  const typeName = litSide.value;
  let narrowedType: LuauType;

  switch (typeName) {
    case 'string':
      narrowedType = StringType;
      break;
    case 'number':
      narrowedType = NumberType;
      break;
    case 'boolean':
      narrowedType = BooleanType;
      break;
    case 'nil':
      narrowedType = NilType;
      break;
    case 'table':
      narrowedType = createTableType(EMPTY_PROPERTIES);
      break;
    case 'function':
      narrowedType = createFunctionType([], AnyType);
      break;
    default:
      return undefined;
  }

  return { symbol, narrowedType };
};

const applyNarrowing = (
  state: CheckerState,
  narrowing: TypeNarrowing | undefined,
  scope = state.env.currentScope,
): void => {
  if (narrowing === undefined) return;
  state.narrowings ??= new WeakMap();
  let refinements = state.narrowings.get(scope);
  if (refinements === undefined) {
    refinements = new Map();
    state.narrowings.set(scope, refinements);
    state.narrowedScopeCount++;
  }
  refinements.set(narrowing.symbol, narrowing.narrowedType);
};

const invalidateNarrowing = (state: CheckerState, symbol: Symbol): void => {
  if (state.narrowedScopeCount === 0 || state.narrowings === undefined) return;
  for (let scope: Scope | undefined = state.env.currentScope; scope !== undefined; scope = scope.parent) {
    state.narrowings.get(scope)?.delete(symbol);
    if (scope.kind === 'Conditional') {
      (state.branchWrites ??= new Set()).add(symbol);
      applyNarrowing(state, { symbol, 'narrowedType': symbol.type }, scope);
      break;
    }
    if (scope.kind === 'Function') break;
  }
};

const lookupClassMethod = (classType: ClassType, methodName: string): ClassMethod | undefined => {
  let current: ClassType | undefined = classType;
  while (current !== undefined) {
    const method = current.methods.get(methodName);
    if (method !== undefined) return method;
    current = current.superclass;
  }
  return undefined;
};

const isInstanceDerived = (classType: ClassType): boolean => {
  let current: ClassType | undefined = classType;
  while (current !== undefined) {
    if (current.name === 'Instance') return true;
    current = current.superclass;
  }
  return false;
};

const lookupClassProperty = (classType: ClassType, propertyName: string): ClassProperty | undefined => {
  let current: ClassType | undefined = classType;
  while (current !== undefined) {
    const prop = current.properties.get(propertyName);
    if (prop !== undefined) return prop;
    current = current.superclass;
  }
  return undefined;
};

/** Checks a Luau program for type errors and produces diagnostics. */
export const checkProgram = (chunk: Chunk, options?: CheckerOptions): TypeCheckResult => {
  let stateOptions = options;
  if (options?.ignoreState === undefined) {
    const lastStatement = chunk.body[chunk.body.length - 1];
    const totalLines = chunkLineCount(chunk) ?? (lastStatement !== undefined ? rangeEndLine(lastStatement.range) : 1);
    const ignoreState = parseIgnoreDirectives(chunk.comments, totalLines);
    stateOptions = options === undefined ? { ignoreState } : { ...options, ignoreState };
  }
  const state = createCheckerState(stateOptions);
  const body = chunk.body;
  const prefixJournal = options?.prefixJournal;
  const prefixCount = options?.prefixStatementCount;
  const recordJournal = options?.recordJournal === true && state.ignoreState.ignoredLines.size === 0;
  let recorder: CheckerJournalRecorder | undefined;
  let startIndex = 0;

  if (
    prefixJournal !== undefined &&
    prefixCount !== undefined &&
    prefixCount > 0 &&
    prefixJournal.mode === state.env.mode &&
    prefixJournal.globals === stateOptions?.globals &&
    options?.classes === undefined &&
    options?.dataTypes === undefined &&
    state.ignoreState.ignoredLines.size === 0 &&
    prefixCount <= prefixJournal.safeCount &&
    prefixCount <= body.length
  ) {
    let prefixMatches = true;
    for (let i = 0; i < prefixCount; i++)
      if (body[i] !== prefixJournal.stmts[i]) {
        prefixMatches = false;
        break;
      }

    if (prefixMatches) {
      const last = prefixCount - 1;
      const diagEnd = prefixJournal.diagEnds[last] ?? 0;
      const bindingEnd = prefixJournal.bindingEnds[last] ?? 0;
      const allSymEnd = prefixJournal.allSymLogEnds[last] ?? 0;
      const globalSymEnd = prefixJournal.globalSymLogEnds[last] ?? 0;
      const globalTypeEnd = prefixJournal.globalTypeLogEnds[last] ?? 0;
      const exportTypeEnd = prefixJournal.exportTypeLogEnds[last] ?? 0;

      for (let i = 0; i < diagEnd; i++) {
        const diag = prefixJournal.diagnostics[i];
        if (diag !== undefined) state.diagnostics.push(diag);
      }
      if (state.env.localBindings !== undefined)
        for (let i = 0; i < bindingEnd; i++) {
          const binding = prefixJournal.localBindings[i];
          if (binding !== undefined) state.env.localBindings.push(binding);
        }
      for (let i = 0; i < allSymEnd; i++) {
        const name = prefixJournal.allSymNames[i];
        const symType = prefixJournal.allSymTypes[i];
        if (name !== undefined && symType !== undefined) state.allSymbols.set(name, symType);
      }
      const globalScope = state.env.globalScope;
      for (let i = 0; i < globalSymEnd; i++) {
        const name = prefixJournal.globalSymNames[i];
        const sym = prefixJournal.globalSymValues[i];
        if (name !== undefined && sym !== undefined) {
          globalScope.symbols.set(name, sym);
          const existingSlot = state.activeSlots.get(name);
          if (existingSlot === undefined) state.activeSlots.set(name, { 'symbol': sym, 'scope': globalScope });
          else {
            existingSlot.symbol = sym;
            existingSlot.scope = globalScope;
          }
        }
      }
      if (globalTypeEnd > 0) {
        const activeTypes = (state.activeTypes ??= new Map());
        for (let i = 0; i < globalTypeEnd; i++) {
          const name = prefixJournal.globalTypeNames[i];
          const aliasType = prefixJournal.globalTypeValues[i];
          if (name !== undefined && aliasType !== undefined) {
            globalScope.types.set(name, aliasType);
            activeTypes.set(name, aliasType);
          }
        }
      }
      if (exportTypeEnd > 0) {
        const exported = (state.exportedTypes ??= new Map());
        for (let i = 0; i < exportTypeEnd; i++) {
          const name = prefixJournal.exportTypeNames[i];
          const expType = prefixJournal.exportTypeValues[i];
          if (name !== undefined && expType !== undefined) exported.set(name, expType);
        }
      }
      if (recordJournal)
        recorder = {
          'mode': state.env.mode,
          'globals': stateOptions?.globals,
          'stmts': prefixJournal.stmts.slice(0, prefixCount),
          'diagEnds': prefixJournal.diagEnds.slice(0, prefixCount),
          'bindingEnds': prefixJournal.bindingEnds.slice(0, prefixCount),
          'allSymLogEnds': prefixJournal.allSymLogEnds.slice(0, prefixCount),
          'globalSymLogEnds': prefixJournal.globalSymLogEnds.slice(0, prefixCount),
          'globalTypeLogEnds': prefixJournal.globalTypeLogEnds.slice(0, prefixCount),
          'exportTypeLogEnds': prefixJournal.exportTypeLogEnds.slice(0, prefixCount),
          'safeCount': prefixCount,
          'allSymNames': prefixJournal.allSymNames.slice(0, allSymEnd),
          'allSymTypes': prefixJournal.allSymTypes.slice(0, allSymEnd),
          'globalSymNames': prefixJournal.globalSymNames.slice(0, globalSymEnd),
          'globalSymValues': prefixJournal.globalSymValues.slice(0, globalSymEnd),
          'globalTypeNames': prefixJournal.globalTypeNames.slice(0, globalTypeEnd),
          'globalTypeValues': prefixJournal.globalTypeValues.slice(0, globalTypeEnd),
          'exportTypeNames': prefixJournal.exportTypeNames.slice(0, exportTypeEnd),
          'exportTypeValues': prefixJournal.exportTypeValues.slice(0, exportTypeEnd),
          'diagnostics': state.diagnostics,
          'localBindings': state.env.localBindings ?? [],
        };
      startIndex = prefixCount;
    }
  }

  if (recordJournal) {
    recorder ??= {
      'mode': state.env.mode,
      'globals': stateOptions?.globals,
      'stmts': [],
      'diagEnds': [],
      'bindingEnds': [],
      'allSymLogEnds': [],
      'globalSymLogEnds': [],
      'globalTypeLogEnds': [],
      'exportTypeLogEnds': [],
      'safeCount': 0,
      'allSymNames': [],
      'allSymTypes': [],
      'globalSymNames': [],
      'globalSymValues': [],
      'globalTypeNames': [],
      'globalTypeValues': [],
      'exportTypeNames': [],
      'exportTypeValues': [],
      'diagnostics': state.diagnostics,
      'localBindings': state.env.localBindings ?? [],
    };
    state.journal = recorder;
    const localBindings = state.env.localBindings;
    for (let i = startIndex; i < body.length; i++) {
      const stmt = body[i];
      if (stmt === undefined) continue;
      checkStatement(state, stmt);
      recorder.stmts.push(stmt);
      recorder.diagEnds.push(state.diagnostics.length);
      recorder.bindingEnds.push(localBindings?.length ?? 0);
      recorder.allSymLogEnds.push(recorder.allSymNames.length);
      recorder.globalSymLogEnds.push(recorder.globalSymNames.length);
      recorder.globalTypeLogEnds.push(recorder.globalTypeNames.length);
      recorder.exportTypeLogEnds.push(recorder.exportTypeNames.length);
      if (
        recorder.safeCount === i &&
        state.modules === undefined &&
        state.narrowings?.has(state.env.globalScope) !== true
      )
        recorder.safeCount++;
    }
  } else
    for (let i = startIndex; i < body.length; i++) {
      const stmt = body[i];
      if (stmt !== undefined) checkStatement(state, stmt);
    }

  return {
    'diagnostics': state.diagnostics,
    'environment': state.env,
    'allSymbols': state.allSymbols,
    'exportedTypes': state.exportedTypes,
    'journal': recorder,
  };
};

const blockAlwaysExits = (statements: ReadonlyArray<Statement>): boolean => {
  const last = statements[statements.length - 1];
  if (last === undefined) return false;

  if (last.kind === 'ReturnStatement') return true;
  if (last.kind === 'BreakStatement') return true;
  if (last.kind === 'ContinueStatement') return true;

  if (last.kind === 'IfStatement') {
    if (last.elseBody === undefined) return false;
    return (
      blockAlwaysExits(last.thenBody) &&
      blockAlwaysExits(last.elseBody) &&
      last.elseifClauses.every(c => blockAlwaysExits(c.body))
    );
  }

  return false;
};

const extractGuardNarrowing = (state: CheckerState, condition: Expression): TypeNarrowing | undefined => {
  if (condition.kind === 'ParenthesizedExpression') return extractGuardNarrowing(state, condition.expression);

  if (condition.kind === 'UnaryExpression' && condition.operator === 'not')
    return extractNarrowing(state, condition.operand);
  if (condition.kind === 'BinaryExpression' && condition.operator === '==')
    return narrowNonNil(state, condition.left, condition.right);

  return undefined;
};

const checkBlock = (state: CheckerState, statements: ReadonlyArray<Statement>): void => {
  for (const stmt of statements) checkStatement(state, stmt);
};

const checkStatement = (state: CheckerState, stmt: Statement): void => {
  switch (stmt.kind) {
    case 'LocalDeclaration':
      checkLocalDeclaration(state, stmt);
      break;

    case 'LocalFunction':
      checkLocalFunction(state, stmt);
      break;

    case 'FunctionDeclaration':
      checkFunctionDeclaration(state, stmt);
      break;

    case 'Assignment':
      checkAssignment(state, stmt);
      break;

    case 'CompoundAssignment':
      checkCompoundAssignment(state, stmt);
      break;

    case 'IfStatement':
      checkIfStatement(state, stmt);
      break;

    case 'WhileStatement':
      checkWhileStatement(state, stmt);
      break;

    case 'RepeatStatement':
      checkRepeatStatement(state, stmt);
      break;

    case 'ForNumeric':
      checkForNumeric(state, stmt);
      break;

    case 'ForGeneric':
      checkForGeneric(state, stmt);
      break;

    case 'DoStatement':
      pushScope(state, 'Block', stmt.range);
      checkBlock(state, stmt.body);
      popScope(state);
      break;

    case 'ReturnStatement':
      checkReturnStatement(state, stmt);
      break;

    case 'BreakStatement':
    case 'ContinueStatement':
      if (state.loopDepth === 0)
        addDiagnostic(
          state,
          `${stmt.kind === 'BreakStatement' ? 'break' : 'continue'} outside of loop`,
          stmt.range,
          'error',
          'E001',
        );
      break;

    case 'TypeAlias':
      checkTypeAlias(state, stmt);
      break;

    case 'ExportStatement': {
      const type = checkTypeAlias(state, stmt.declaration);
      if (state.env.currentScope === state.env.globalScope) {
        state.exportedTypes ??= new Map();
        state.exportedTypes.set(stmt.declaration.name.name, type);
        if (state.journal !== undefined) {
          state.journal.exportTypeNames.push(stmt.declaration.name.name);
          state.journal.exportTypeValues.push(type);
        }
      }
      break;
    }

    case 'CallStatement':
      inferExpression(state, stmt.expression);
      break;

    case 'ErrorStatement':
      break;
  }
};

const resolveDocTypeAnnotation = (state: CheckerState, typeStr: string): LuauType | undefined => {
  const trimmed = typeStr.trim();

  if (trimmed.endsWith('?')) {
    const baseType = resolveDocTypeAnnotation(state, trimmed.slice(0, -1));
    if (baseType === undefined) return undefined;
    return createUnionType([baseType, NilType]);
  }

  if (trimmed.includes('|')) {
    const parts = trimmed.split('|').map(p => p.trim());
    const resolvedTypes: LuauType[] = [];
    for (const part of parts) {
      const resolved = resolveDocTypeAnnotation(state, part);
      if (resolved === undefined) return undefined;
      resolvedTypes.push(resolved);
    }
    return createUnionType(resolvedTypes);
  }

  if (trimmed.endsWith('[]')) {
    const elementType = resolveDocTypeAnnotation(state, trimmed.slice(0, -2));
    if (elementType === undefined) return undefined;
    return createArrayType(elementType);
  }

  switch (trimmed) {
    case 'nil':
      return NilType;
    case 'boolean':
    case 'bool':
      return BooleanType;
    case 'number':
    case 'int':
    case 'integer':
    case 'float':
    case 'double':
      return NumberType;
    case 'string':
      return StringType;
    case 'thread':
      return { 'kind': 'Primitive', 'name': 'thread' };
    case 'buffer':
      return { 'kind': 'Primitive', 'name': 'buffer' };
    case 'any':
      return AnyType;
    case 'void':
      return NilType;
    case 'table':
      return createTableType(EMPTY_PROPERTIES);
    case 'function':
      return createFunctionType([], AnyType);
    default: {
      const alias = lookupStateTypeAlias(state, trimmed);
      if (alias !== undefined) return alias;
      const classType = state.env.classes.get(trimmed);
      if (classType !== undefined) return classType;
      return undefined;
    }
  }
};

const bindLocalName = (
  state: CheckerState,
  name: Identifier,
  annotatedType: TypeAnnotation | undefined,
  value: LuauType | undefined,
  initializerExpr: Expression | undefined,
  docComment: DocComment | undefined,
  visibleFrom: LocalDeclaration['range']['end'],
  isConst: boolean,
): void => {
  const valueType = value ?? AnyType;
  let declaredType: LuauType;

  if (annotatedType !== undefined) {
    declaredType = resolveTypeAnnotation(state, annotatedType);

    if (
      value !== undefined &&
      state.env.mode !== 'nonstrict' &&
      isAssignable(valueType, declaredType, getCovariantContext(state.env.mode)) === false &&
      shouldReportDiagnostic(state, name.range)
    )
      addDiagnostic(
        state,
        `Type '${typeToString(valueType)}' is not assignable to type '${typeToString(declaredType)}'`,
        name.range,
        'error',
        'E002',
      );
  } else if (docComment !== undefined && docComment.type !== undefined) {
    const docType = resolveDocTypeAnnotation(state, docComment.type);
    declaredType = docType !== undefined ? docType : widenTypeForMutableVariable(valueType);
  } else declaredType = widenTypeForMutableVariable(valueType);
  const symbol = defineStateSymbol(
    state,
    name.name,
    declaredType,
    'Variable',
    isConst === false,
    docComment,
    name.range,
    visibleFrom,
  );
  if (state.modules !== undefined) {
    let initializer = initializerExpr;
    while (initializer?.kind === 'ParenthesizedExpression') initializer = initializer.expression;
    const module = initializer?.kind === 'CallExpression' ? state.modules.get(initializer) : undefined;
    if (module !== undefined) state.modules.set(symbol, module);
  }
  trackSymbol(state, name.name, declaredType);
};

const checkLocalDeclaration = (state: CheckerState, decl: LocalDeclaration): void => {
  const docComment = decl.docComment;
  if (decl.names.length === 1 && decl.values.length <= 1) {
    const firstName = decl.names[0];
    if (firstName === undefined) return;
    const firstExpr = decl.values[0];
    const firstValue = firstExpr !== undefined ? inferExpression(state, firstExpr) : undefined;
    bindLocalName(
      state,
      firstName,
      decl.types[0],
      firstValue,
      firstExpr,
      docComment,
      rangeEndPosition(decl.range),
      decl.isConst,
    );
    return;
  }

  const valueTypes: LuauType[] = [];
  for (const value of decl.values) valueTypes.push(inferExpression(state, value));

  for (let i = 0; i < decl.names.length; i++) {
    const name = decl.names[i];
    if (name === undefined) continue;
    bindLocalName(
      state,
      name,
      decl.types[i],
      valueTypes[i],
      decl.values[i],
      docComment,
      rangeEndPosition(decl.range),
      decl.isConst,
    );
  }
};

const checkLocalFunction = (state: CheckerState, decl: LocalFunction): void => {
  if (decl.isConst) defineStateSymbol(state, decl.name.name, AnyType, 'Function', false);
  const funcType = checkFunctionExpressionWithDocComment(state, decl.func, decl.docComment);
  defineStateSymbol(
    state,
    decl.name.name,
    funcType,
    'Function',
    decl.isConst === false,
    decl.docComment,
    decl.name.range,
    rangeStartPosition(decl.name.range),
  );
  trackSymbol(state, decl.name.name, funcType);
};

const checkFunctionDeclaration = (state: CheckerState, decl: FunctionDeclaration): void => {
  const funcType = checkFunctionExpressionWithDocComment(state, decl.func, decl.docComment);

  if (decl.name.path.length === 0 && decl.name.method === undefined) {
    let bindingScope = state.env.currentScope;

    if (decl.isLocal === false) {
      const slot = state.activeSlots.get(decl.name.base.name);
      const existing = slot?.symbol ?? state.baseGlobalSymbols.get(decl.name.base.name);
      if (existing !== undefined) {
        if (rejectConstReassignment(state, decl.name.base, existing)) return;
        invalidateNarrowing(state, existing);
      }
      bindingScope =
        existing === undefined || existing.kind === 'Global'
          ? state.env.globalScope
          : (slot?.scope ?? state.env.globalScope);
    }

    defineStateSymbol(
      state,
      decl.name.base.name,
      funcType,
      'Function',
      true,
      decl.docComment,
      decl.name.base.range,
      rangeStartPosition(decl.name.base.range),
      bindingScope,
    );
    trackSymbol(state, decl.name.base.name, funcType);
  }
};

const checkFunctionExpression = (state: CheckerState, func: FunctionExpression): FunctionType =>
  checkFunctionExpressionWithDocComment(state, func, undefined);

const checkFunctionExpressionWithDocComment = (
  state: CheckerState,
  func: FunctionExpression,
  docComment: DocComment | undefined,
): FunctionType => {
  pushScope(state, 'Function', func.range);

  let typeParams: TypeParameterDef[] | undefined;
  if (func.typeParams !== undefined && func.typeParams.length > 0) {
    typeParams = [];
    for (const param of func.typeParams) {
      const constraint = param.constraint !== undefined ? resolveTypeAnnotation(state, param.constraint) : undefined;
      const defaultType = param.defaultType !== undefined ? resolveTypeAnnotation(state, param.defaultType) : undefined;
      typeParams.push({ 'name': param.name, constraint, defaultType });
    }
  }

  let docParamTypes: Map<string, LuauType> | undefined;
  if (docComment !== undefined && docComment.params.length > 0)
    for (const docParam of docComment.params)
      if (docParam.type !== undefined) {
        const resolvedType = resolveDocTypeAnnotation(state, docParam.type);
        if (resolvedType !== undefined) {
          docParamTypes ??= new Map();
          docParamTypes.set(docParam.name, resolvedType);
        }
      }

  const params: FunctionParam[] = [];
  for (const param of func.params)
    if (param.name !== undefined) {
      const paramType =
        param.type !== undefined
          ? resolveTypeAnnotation(state, param.type)
          : (docParamTypes?.get(param.name.name) ?? AnyType);
      params.push({ 'name': param.name.name, 'type': paramType, 'optional': false });
      defineStateSymbol(
        state,
        param.name.name,
        paramType,
        'Parameter',
        false,
        undefined,
        param.name.range,
        rangeEndPosition(param.name.range),
      );
      trackSymbol(state, param.name.name, paramType);
    } else if (param.isVariadic) {
      const varargType = param.type !== undefined ? resolveTypeAnnotation(state, param.type) : AnyType;
      params.push({ 'name': undefined, 'type': varargType, 'optional': true });
    }

  let declaredReturnType: LuauType | undefined;
  const docReturnTypeName = docComment?.returns[0]?.type;
  if (func.returnType !== undefined) declaredReturnType = resolveTypeAnnotation(state, func.returnType);
  else if (docReturnTypeName !== undefined) declaredReturnType = resolveDocTypeAnnotation(state, docReturnTypeName);

  const savedReturnType = state.returnType;
  const savedVariadic = state.isVariadic;
  state.returnType = declaredReturnType;
  state.isVariadic = func.isVariadic;

  checkBlock(state, func.body);

  if (
    declaredReturnType !== undefined &&
    state.env.mode === 'strict' &&
    (declaredReturnType.kind !== 'Primitive' || declaredReturnType.name !== 'nil') &&
    blockAlwaysExits(func.body) === false &&
    shouldReportDiagnostic(state, func.range)
  )
    addDiagnostic(
      state,
      `Function with declared return type '${typeToString(declaredReturnType)}' must return a value on all code paths`,
      func.range,
      'error',
      'E013',
    );
  state.returnType = savedReturnType;
  state.isVariadic = savedVariadic;
  popScope(state);

  return createFunctionType(
    params,
    declaredReturnType ?? AnyType,
    typeParams === undefined ? { 'isVariadic': func.isVariadic } : { typeParams, 'isVariadic': func.isVariadic },
  );
};

const rejectConstReassignment = (state: CheckerState, target: Identifier, symbol: Symbol): boolean => {
  if (symbol.mutable || (symbol.kind !== 'Variable' && symbol.kind !== 'Function')) return false;
  addDiagnostic(state, `Cannot reassign const binding '${target.name}'`, target.range, 'error', 'E014');
  return true;
};

const checkAssignment = (state: CheckerState, stmt: Assignment): void => {
  const isSingle = stmt.targets.length === 1 && stmt.values.length <= 1;
  let singleValueType: LuauType | undefined;
  let valueTypes: LuauType[] | undefined;
  if (isSingle) {
    const firstVal = stmt.values[0];
    singleValueType = firstVal !== undefined ? inferExpression(state, firstVal) : NilType;
  } else {
    valueTypes = [];
    for (const v of stmt.values) valueTypes.push(inferExpression(state, v));
  }

  for (let i = 0; i < stmt.targets.length; i++) {
    const target = stmt.targets[i];
    if (target === undefined) continue;
    const valueType = isSingle ? (singleValueType ?? NilType) : (valueTypes?.[i] ?? NilType);

    let targetType: LuauType;
    if (target.kind === 'Identifier') {
      const symbol = lookupStateSymbol(state, target.name);
      if (symbol !== undefined) {
        if (rejectConstReassignment(state, target, symbol)) continue;
        invalidateNarrowing(state, symbol);
      }
      targetType = symbol !== undefined ? symbol.type : inferExpression(state, target);
    } else targetType = inferExpression(state, target);

    if (
      targetType.kind !== 'Any' &&
      state.env.mode !== 'nonstrict' &&
      isAssignable(valueType, targetType, getCovariantContext(state.env.mode)) === false &&
      shouldReportDiagnostic(state, target.range)
    )
      addDiagnostic(
        state,
        `Type '${typeToString(valueType)}' is not assignable to type '${typeToString(targetType)}'`,
        target.range,
        'error',
        'E002',
      );
  }
};

const checkCompoundAssignment = (state: CheckerState, stmt: CompoundAssignment): void => {
  const target = stmt.target;
  const symbol = target.kind === 'Identifier' ? lookupStateSymbol(state, target.name) : undefined;
  const rejected =
    target.kind === 'Identifier' && symbol !== undefined && rejectConstReassignment(state, target, symbol);
  const targetType = rejected
    ? AnyType
    : symbol === undefined
      ? inferExpression(state, target)
      : refinedType(state, symbol);
  const valueType = inferExpression(state, stmt.value);
  if (symbol !== undefined && rejected === false) invalidateNarrowing(state, symbol);

  if (rejected || state.env.mode === 'nonstrict') return;

  if (Object.hasOwn(COMPOUND_NUMERIC_OPS, stmt.operator)) {
    const ctx = getCovariantContext(state.env.mode);
    if (isSubtype(targetType, NumberType, ctx) === false)
      addDiagnostic(state, `Operator '${stmt.operator}' requires numeric operand`, stmt.target.range, 'error', 'E003');
    if (isSubtype(valueType, NumberType, ctx) === false)
      addDiagnostic(state, `Operator '${stmt.operator}' requires numeric operand`, stmt.value.range, 'error', 'E003');
  } else if (
    stmt.operator === '..=' &&
    isSubtype(targetType, STRING_OR_NUMBER_TYPE, getCovariantContext(state.env.mode)) === false
  )
    addDiagnostic(
      state,
      `Operator '${stmt.operator}' requires string or number operand`,
      stmt.target.range,
      'error',
      'E003',
    );
};

const checkConditionalBranch = (
  state: CheckerState,
  body: ReadonlyArray<Statement>,
  range: NodeRange,
  narrowing?: TypeNarrowing,
): Set<Symbol> | undefined => {
  const outerWrites = state.branchWrites;
  state.branchWrites = undefined;
  pushScope(state, 'Conditional', range);
  applyNarrowing(state, narrowing);
  checkBlock(state, body);
  popScope(state);
  const writes = state.branchWrites;
  state.branchWrites = outerWrites;
  return writes !== undefined && blockAlwaysExits(body) === false ? writes : undefined;
};

const checkIfStatement = (state: CheckerState, stmt: IfStatement): void => {
  inferExpression(state, stmt.condition);

  let writes = checkConditionalBranch(state, stmt.thenBody, stmt.thenRange, extractNarrowing(state, stmt.condition));

  for (const clause of stmt.elseifClauses) {
    inferExpression(state, clause.condition);

    const nextWrites = checkConditionalBranch(
      state,
      clause.body,
      clause.range,
      extractNarrowing(state, clause.condition),
    );
    if (writes === undefined) writes = nextWrites;
    else if (nextWrites !== undefined) for (const symbol of nextWrites) writes.add(symbol);
  }

  if (stmt.elseBody !== undefined) {
    const elseRange =
      stmt.elseBody[0] !== undefined ? spanRanges(stmt.elseBody[0].range, stmt.range) : emptyRangeAtEnd(stmt.range);
    const nextWrites = checkConditionalBranch(state, stmt.elseBody, elseRange);
    if (writes === undefined) writes = nextWrites;
    else if (nextWrites !== undefined) for (const symbol of nextWrites) writes.add(symbol);
  }

  if (writes !== undefined) for (const symbol of writes) invalidateNarrowing(state, symbol);

  if (stmt.elseifClauses.length === 0 && stmt.elseBody === undefined && blockAlwaysExits(stmt.thenBody))
    applyNarrowing(state, extractGuardNarrowing(state, stmt.condition));
};

const checkWhileStatement = (state: CheckerState, stmt: WhileStatement): void => {
  inferExpression(state, stmt.condition);
  pushScope(state, 'Loop', stmt.range);
  checkBlock(state, stmt.body);
  popScope(state);
};

const checkRepeatStatement = (state: CheckerState, stmt: RepeatStatement): void => {
  pushScope(state, 'Loop', stmt.range);
  checkBlock(state, stmt.body);
  inferExpression(state, stmt.condition);
  popScope(state);
};

const checkForNumeric = (state: CheckerState, stmt: ForNumeric): void => {
  const startType = inferExpression(state, stmt.start);
  const endType = inferExpression(state, stmt.end);
  const stepType = stmt.step !== undefined ? inferExpression(state, stmt.step) : NumberType;

  if (state.env.mode !== 'nonstrict') {
    const ctx = getCovariantContext(state.env.mode);
    if (isSubtype(startType, NumberType, ctx) === false)
      addDiagnostic(state, 'For loop start must be a number', stmt.start.range, 'error', 'E004');
    if (isSubtype(endType, NumberType, ctx) === false)
      addDiagnostic(state, 'For loop end must be a number', stmt.end.range, 'error', 'E004');
    if (stmt.step !== undefined && isSubtype(stepType, NumberType, ctx) === false)
      addDiagnostic(state, 'For loop step must be a number', stmt.step.range, 'error', 'E004');
  }

  pushScope(state, 'Loop', stmt.range);
  defineStateSymbol(
    state,
    stmt.variable.name,
    NumberType,
    'Variable',
    true,
    undefined,
    stmt.variable.range,
    stmt.bodyStart,
  );
  trackSymbol(state, stmt.variable.name, NumberType);
  checkBlock(state, stmt.body);
  popScope(state);
};

const inferForGenericTypes = (state: CheckerState, stmt: ForGeneric): LuauType[] => {
  const [firstIter] = stmt.iterators;
  if (firstIter === undefined) return [];

  if (firstIter.kind === 'CallExpression' && firstIter.callee.kind === 'Identifier') {
    const funcName = firstIter.callee.name;
    const [tableArg] = firstIter.args;
    if ((funcName === 'pairs' || funcName === 'ipairs') && tableArg !== undefined) {
      const tableType = resolveType(inferExpression(state, tableArg));

      if (tableType.kind === 'Table') {
        if (funcName === 'ipairs') {
          const valueType = tableType.indexer !== undefined ? tableType.indexer.valueType : AnyType;
          return [NumberType, valueType];
        }

        if (tableType.indexer !== undefined) return [tableType.indexer.keyType, tableType.indexer.valueType];

        if (tableType.properties.size > 0) {
          const valueTypes = [...tableType.properties.values()].map(prop => prop.type);
          const [onlyType] = valueTypes;
          const valueType = valueTypes.length === 1 && onlyType !== undefined ? onlyType : createUnionType(valueTypes);
          return [StringType, valueType];
        }
      }
    }
  }

  if (firstIter.kind !== 'CallExpression') {
    const iterType = resolveType(inferExpression(state, firstIter));
    if (iterType.kind === 'Table') {
      if (iterType.indexer !== undefined) return [iterType.indexer.keyType, iterType.indexer.valueType];
      if (iterType.properties.size > 0) {
        const valueTypes = [...iterType.properties.values()].map(prop => prop.type);
        const [onlyType] = valueTypes;
        const valueType = valueTypes.length === 1 && onlyType !== undefined ? onlyType : createUnionType(valueTypes);
        return [StringType, valueType];
      }
    }
  }

  return [];
};

const checkForGeneric = (state: CheckerState, stmt: ForGeneric): void => {
  for (const iter of stmt.iterators) inferExpression(state, iter);

  const inferredTypes = inferForGenericTypes(state, stmt);

  pushScope(state, 'Loop', stmt.range);

  for (let i = 0; i < stmt.variables.length; i++) {
    const variable = stmt.variables[i];
    if (variable === undefined) continue;
    const varType = inferredTypes[i] ?? AnyType;
    defineStateSymbol(state, variable.name, varType, 'Variable', true, undefined, variable.range, stmt.bodyStart);
    trackSymbol(state, variable.name, varType);
  }

  checkBlock(state, stmt.body);
  popScope(state);
};

const checkReturnStatement = (state: CheckerState, stmt: ReturnStatement): void => {
  const firstExpr = stmt.values[0];
  const actualReturnType = firstExpr !== undefined ? inferExpression(state, firstExpr) : NilType;
  for (let i = 1; i < stmt.values.length; i++) {
    const expr = stmt.values[i];
    if (expr !== undefined) inferExpression(state, expr);
  }

  if (
    state.returnType !== undefined &&
    state.env.mode !== 'nonstrict' &&
    isAssignable(actualReturnType, state.returnType, getCovariantContext(state.env.mode)) === false &&
    shouldReportDiagnostic(state, stmt.range)
  )
    addDiagnostic(
      state,
      `Return type '${typeToString(actualReturnType)}' is not assignable to expected type '${typeToString(state.returnType)}'`,
      stmt.range,
      'error',
      'E005',
    );
};
const checkTypeAlias = (state: CheckerState, stmt: TypeAlias): LuauType => {
  defineStateTypeAlias(state, stmt.name.name, { 'kind': 'TypeReference', 'name': stmt.name.name });

  if (stmt.typeParams !== undefined && stmt.typeParams.length > 0) {
    pushScope(state, 'Block', stmt.range);
    for (const param of stmt.typeParams) {
      const defaultType = param.defaultType !== undefined ? resolveTypeAnnotation(state, param.defaultType) : AnyType;
      defineStateTypeAlias(state, param.name, defaultType);
    }
  }

  const resolvedType = resolveTypeAnnotation(state, stmt.type);

  if (stmt.typeParams !== undefined && stmt.typeParams.length > 0) popScope(state);

  defineStateTypeAlias(state, stmt.name.name, resolvedType);
  return resolvedType;
};

const inferExpression = (state: CheckerState, expr: Expression): LuauType => {
  switch (expr.kind) {
    case 'Identifier':
      return inferIdentifier(state, expr);

    case 'NilLiteral':
      return NilType;

    case 'BooleanLiteral':
      return state.env.mode === 'strict' ? createBooleanLiteral(expr.value) : BooleanType;

    case 'NumberLiteral':
      return state.env.mode === 'strict' ? createNumberLiteral(expr.value) : NumberType;

    case 'StringLiteral':
      return state.env.mode === 'strict' ? createStringLiteral(expr.value) : StringType;

    case 'VarargExpression':
      return AnyType;

    case 'FunctionExpression':
      return checkFunctionExpression(state, expr);

    case 'TableExpression':
      return inferTableExpression(state, expr);

    case 'BinaryExpression':
      return inferBinaryExpression(state, expr);

    case 'UnaryExpression':
      return inferUnaryExpression(state, expr);

    case 'CallExpression':
      return inferCallExpression(state, expr);

    case 'MethodCallExpression':
      return inferMethodCallExpression(state, expr);

    case 'IndexExpression':
      return inferIndexExpression(state, expr);

    case 'MemberExpression':
      return inferMemberExpression(state, expr);

    case 'IfExpression':
      return inferIfExpression(state, expr);

    case 'TypeCastExpression': {
      const exprType = inferExpression(state, expr.expression);
      const castType = resolveTypeAnnotation(state, expr.type);

      if (state.env.mode === 'strict' && expr.expression.kind === 'TableExpression') {
        const resolvedExpr = resolveType(exprType, state.env.classes);
        const resolvedCast = resolveType(castType, state.env.classes);
        if (resolvedExpr.kind === 'Table' && resolvedCast.kind === 'Table')
          for (const field of expr.expression.fields) {
            if (field.kind !== 'TableFieldKey') continue;
            const targetProp = resolvedCast.properties.get(field.key.name);
            if (targetProp === undefined) continue;
            const fieldProp = resolvedExpr.properties.get(field.key.name);
            if (fieldProp === undefined) continue;
            const fieldType = resolveType(fieldProp.type, state.env.classes);
            const targetType = resolveType(targetProp.type, state.env.classes);
            if (
              isAssignable(fieldType, targetType, getCovariantContext(state.env.mode)) === false &&
              shouldReportDiagnostic(state, field.value.range)
            )
              addDiagnostic(
                state,
                `Type '${typeToString(fieldType)}' is not assignable to type '${typeToString(targetType)}' for field '${field.key.name}'`,
                field.value.range,
                'error',
                'E002',
              );
          }
      }
      return castType;
    }

    case 'InterpolatedString':
      return StringType;

    case 'ParenthesizedExpression':
      return inferExpression(state, expr.expression);

    case 'ErrorExpression':
      return AnyType;

    default:
      return AnyType;
  }
};

const inferIdentifier = (state: CheckerState, id: Identifier): LuauType => {
  const symbol = lookupStateSymbol(state, id.name);

  if (symbol === undefined) {
    if (state.env.mode === 'strict') addDiagnostic(state, `Unknown identifier '${id.name}'`, id.range, 'error', 'E006');
    return AnyType;
  }

  return refinedType(state, symbol);
};

const leafDedupKey = (type: LuauType): string | undefined => {
  switch (type.kind) {
    case 'Primitive':
      return `P:${type.name}`;
    case 'Literal':
      return `L:${type.baseType}:${String(type.value)}`;
    case 'Enum':
      return `E:${type.name}`;
    case 'TypeVariable':
      return `V:${type.id}`;
    default:
      return undefined;
  }
};

const commonElementTypes = (elementTypes: ReadonlyArray<LuauType>, ctx: SubtypeContext): LuauType => {
  const count = elementTypes.length;
  const first = elementTypes[0];
  if (first === undefined) return AnyType;
  if (count === 1) return first;

  let allIdentical = true;
  for (let i = 1; i < count; i++)
    if (elementTypes[i] !== first) {
      allIdentical = false;
      break;
    }
  if (allIdentical) return first;

  let onlySimpleLeaves = true;
  let hasString = false;
  let hasNumber = false;
  let hasBoolean = false;
  for (let i = 0; i < count; i++) {
    const t = elementTypes[i];
    if (t === undefined) continue;
    if (t.kind === 'Primitive') {
      if (t.name === 'string') hasString = true;
      else if (t.name === 'number') hasNumber = true;
      else if (t.name === 'boolean') hasBoolean = true;
    } else if (t.kind !== 'Literal' && t.kind !== 'Enum' && t.kind !== 'TypeVariable') {
      onlySimpleLeaves = false;
      break;
    }
  }

  if (onlySimpleLeaves) {
    const seen = new Set<string>();
    const unique: LuauType[] = [];
    for (let i = 0; i < count; i++) {
      const t = elementTypes[i];
      if (t === undefined) continue;
      if (
        t.kind === 'Literal' &&
        ((t.baseType === 'string' && hasString) ||
          (t.baseType === 'number' && hasNumber) ||
          (t.baseType === 'boolean' && hasBoolean))
      )
        continue;
      const key = leafDedupKey(t);
      if (key === undefined || seen.has(key)) continue;
      seen.add(key);
      unique.push(t);
    }
    const only = unique[0];
    if (unique.length === 1 && only !== undefined) return only;
    if (unique.length > 1) return { 'kind': 'Union', 'types': unique };
  }

  let elementType = first;
  for (let i = 1; i < count; i++) {
    const next = elementTypes[i];
    if (next !== undefined) elementType = commonType(elementType, next, ctx);
  }
  return elementType;
};

const inferTableExpression = (state: CheckerState, table: TableExpression): TableType => {
  if (table.fields.length === 0) return createTableType(EMPTY_PROPERTIES);

  let properties: Map<string, PropertyType> | undefined;
  let isArray = true;
  let arrayIndex = 1;
  const elementTypes: LuauType[] = [];

  const ensureProperties = (): Map<string, PropertyType> => {
    if (properties !== undefined) return properties;
    properties = new Map();
    for (let i = 0; i < elementTypes.length; i++) {
      const elementType = elementTypes[i];
      if (elementType !== undefined)
        properties.set(String(i + 1), { 'type': elementType, 'readonly': false, 'optional': false });
    }
    return properties;
  };

  for (const field of table.fields)
    switch (field.kind) {
      case 'TableFieldKey':
        isArray = false;
        ensureProperties().set(field.key.name, {
          'type': inferExpression(state, field.value),
          'readonly': false,
          'optional': false,
        });
        break;

      case 'TableFieldIndex': {
        isArray = false;
        const propMap = ensureProperties();
        const indexType = inferExpression(state, field.index);
        const valueType = inferExpression(state, field.value);
        if (field.index.kind === 'StringLiteral')
          propMap.set(field.index.value, {
            'type': valueType,
            'readonly': false,
            'optional': false,
          });
        else if (indexType.kind === 'Literal' && indexType.baseType === 'string')
          propMap.set(String(indexType.value), {
            'type': valueType,
            'readonly': false,
            'optional': false,
          });
        break;
      }

      case 'TableFieldValue': {
        const valueType = inferExpression(state, field.value);
        if (isArray) {
          elementTypes.push(valueType);
          arrayIndex++;
        } else
          ensureProperties().set(String(arrayIndex++), { 'type': valueType, 'readonly': false, 'optional': false });
        break;
      }
    }

  if (isArray && elementTypes.length > 0)
    return createArrayType(commonElementTypes(elementTypes, getCovariantContext(state.env.mode)));

  return createTableType(properties ?? EMPTY_PROPERTIES);
};

const mathTypeNames = new Set(['Vector3', 'Vector2', 'CFrame', 'UDim', 'UDim2', 'Color3']);

const hasMathMembers = (t: TableType): boolean => {
  if (t.properties.has('X') && t.properties.has('Y')) return true;
  if (t.properties.has('Width') && t.properties.has('Height')) return true;
  if (t.properties.has('Scale') && t.properties.has('Offset')) return true;
  return false;
};

const isNumericCompatible = (t: LuauType): boolean => {
  if (t.kind === 'Any' || t.kind === 'Error') return true;
  if (t.kind === 'Primitive' && t.name === 'number') return true;
  if (t.kind === 'Literal' && t.baseType === 'number') return true;
  if (t.kind === 'TypeReference' && mathTypeNames.has(t.name)) return true;
  if (t.kind === 'Union') return t.types.some(member => isNumericCompatible(member));
  if (t.kind === 'Table') return hasMathMembers(t);
  return false;
};

const isDefinitelyNumeric = (t: LuauType): boolean => {
  if (t.kind === 'Any' || t.kind === 'Error') return true;
  if (t.kind === 'Primitive' && t.name === 'number') return true;
  if (t.kind === 'Literal' && t.baseType === 'number') return true;
  if (t.kind === 'TypeReference' && mathTypeNames.has(t.name)) return true;
  if (t.kind === 'Union') return t.types.every(member => isDefinitelyNumeric(member));
  if (t.kind === 'Table') return hasMathMembers(t);
  return false;
};

const getMathType = (t: LuauType): LuauType | undefined => {
  if (t.kind === 'TypeReference' && mathTypeNames.has(t.name)) return t;
  if (t.kind === 'Class' && mathTypeNames.has(t.name)) return t;
  if (t.kind === 'Table' && hasMathMembers(t)) return t;
  return undefined;
};

const checkNumericOperand = (state: CheckerState, operator: string, original: LuauType, range: NodeRange): void => {
  if (
    (original.kind === 'Primitive' && original.name === 'number') ||
    (original.kind === 'Literal' && original.baseType === 'number') ||
    original.kind === 'Any' ||
    original.kind === 'Error'
  )
    return;

  const resolved = resolveType(original, state.env.classes);
  if (isNumericCompatible(resolved) === false) {
    if (shouldReportDiagnostic(state, range))
      addDiagnostic(
        state,
        `Operator '${operator}' cannot be applied to type '${typeToString(original)}'`,
        range,
        'error',
        'E011',
      );
  } else if (
    isDefinitelyNumeric(resolved) === false &&
    state.env.mode !== 'nonstrict' &&
    shouldReportDiagnostic(state, range)
  )
    addDiagnostic(
      state,
      `Operator '${operator}' cannot be applied to type '${typeToString(original)}'`,
      range,
      'error',
      'E011',
    );
};
const inferBinaryExpression = (state: CheckerState, expr: BinaryExpression): LuauType => {
  const leftType = inferExpression(state, expr.left);
  const rightType = inferExpression(state, expr.right);

  switch (expr.operator) {
    case '+':
    case '-':
    case '*':
    case '/':
    case '//':
    case '%':
    case '^': {
      checkNumericOperand(state, expr.operator, leftType, expr.left.range);
      checkNumericOperand(state, expr.operator, rightType, expr.right.range);

      if (leftType.kind !== 'Primitive' && leftType.kind !== 'Literal') {
        const leftMathType = getMathType(resolveType(leftType, state.env.classes));
        if (leftMathType !== undefined) return leftMathType;
      }

      if (rightType.kind !== 'Primitive' && rightType.kind !== 'Literal') {
        const rightMathType = getMathType(resolveType(rightType, state.env.classes));
        if (rightMathType !== undefined) return rightMathType;
      }

      return NumberType;
    }

    case '<':
    case '<=':
    case '>':
    case '>=':
    case '==':
    case '~=':
      return BooleanType;

    case '..':
      return StringType;

    case 'and':
      if (selectByTruthiness(leftType, true).kind === 'Never') return leftType;
      return unionOf(selectByTruthiness(leftType, false), rightType);

    case 'or':
      if (selectByTruthiness(leftType, false).kind === 'Never') return leftType;
      return unionOf(selectByTruthiness(leftType, true), rightType);

    default:
      return AnyType;
  }
};

const inferUnaryExpression = (state: CheckerState, expr: UnaryExpression): LuauType => {
  inferExpression(state, expr.operand);

  switch (expr.operator) {
    case '-':
      return NumberType;

    case 'not':
      return BooleanType;

    case '#':
      return NumberType;

    default:
      return AnyType;
  }
};

const inferInstanceNewCall = (state: CheckerState, expr: CallExpression): LuauType | undefined => {
  if (expr.callee.kind !== 'MemberExpression') return undefined;
  if (expr.callee.object.kind !== 'Identifier') return undefined;
  if (expr.callee.object.name !== 'Instance') return undefined;
  if (expr.callee.property.name !== 'new') return undefined;
  const [firstArg] = expr.args;
  if (firstArg === undefined) return undefined;
  if (firstArg.kind !== 'StringLiteral') return undefined;

  const className = firstArg.value;
  const classType = state.env.classes.get(className);
  if (classType !== undefined) return classType;

  const instanceClass = state.env.classes.get('Instance');
  return instanceClass;
};

const inferCallExpression = (state: CheckerState, expr: CallExpression): LuauType => {
  const calleeType = resolveType(inferExpression(state, expr.callee), state.env.classes);

  for (const arg of expr.args) inferExpression(state, arg);

  const instanceNewType = inferInstanceNewCall(state, expr);
  if (instanceNewType !== undefined) return instanceNewType;

  const requiredModule = inferRequireCall(state, expr);
  if (requiredModule !== undefined) {
    state.modules ??= new WeakMap();
    state.modules.set(expr, requiredModule);
    return requiredModule.valueType;
  }

  if (calleeType.kind === 'Function') return resolveType(calleeType.returnType, state.env.classes);

  if (calleeType.kind === 'Any') return AnyType;

  if (calleeType.kind === 'Error') return calleeType;

  if (state.env.mode === 'strict' && shouldReportDiagnostic(state, expr.callee.range))
    addDiagnostic(state, `Type '${typeToString(calleeType)}' is not callable`, expr.callee.range, 'error', 'E007');
  return createErrorType('not callable');
};

const extractStringLiteral = (expr: Expression): string | undefined => {
  if (expr.kind === 'StringLiteral') return expr.value;
  return undefined;
};

const extractRequirePath = (expr: Expression): string[] | undefined => {
  if (expr.kind === 'Identifier') return [expr.name];

  if (expr.kind === 'MemberExpression') {
    const objectPath = extractRequirePath(expr.object);
    if (objectPath === undefined) return undefined;
    return [...objectPath, expr.property.name];
  }

  if (expr.kind === 'IndexExpression') {
    const objectPath = extractRequirePath(expr.object);
    if (objectPath === undefined) return undefined;
    if (expr.index.kind === 'StringLiteral') return [...objectPath, expr.index.value];
    return undefined;
  }

  return undefined;
};

const inferRequireCall = (state: CheckerState, expr: CallExpression): RequiredModule | undefined => {
  if (state.requireResolver === undefined) return undefined;
  if (expr.callee.kind !== 'Identifier' || expr.callee.name !== 'require') return undefined;
  if (lookupStateSymbol(state, 'require')?.kind !== 'Global') return undefined;

  const firstArg = expr.args[0];
  if (firstArg === undefined) return undefined;
  if (firstArg.kind === 'StringLiteral') return state.requireResolver(firstArg.value);
  const pathParts = extractRequirePath(firstArg);
  if (pathParts === undefined || pathParts.length === 0) return undefined;

  const filtered = pathParts[0] === 'game' ? pathParts.slice(1) : pathParts;
  if (filtered.length === 0) return undefined;

  return state.requireResolver(filtered);
};

const optionalClassMethods = new Set([
  'FindFirstChildOfClass',
  'FindFirstChildWhichIsA',
  'FindFirstAncestorOfClass',
  'FindFirstAncestorWhichIsA',
]);

const inferSpecialMethodReturnType = (
  state: CheckerState,
  objectType: LuauType,
  methodName: string,
  args: ReadonlyArray<Expression>,
): LuauType | undefined => {
  const [firstArg] = args;
  const nameArg = firstArg === undefined ? undefined : extractStringLiteral(firstArg);

  if (methodName === 'GetService' && nameArg !== undefined) {
    const serviceClass = state.env.classes.get(nameArg);
    if (serviceClass !== undefined) return serviceClass;
  }

  if (methodName === 'Clone' && args.length === 0) if (objectType.kind === 'Class') return objectType;

  if (optionalClassMethods.has(methodName) && nameArg !== undefined) {
    const classType = state.env.classes.get(nameArg);
    if (classType !== undefined) return createUnionType([classType, NilType]);
  }

  if (methodName === 'WaitForChild' && nameArg !== undefined && objectType.kind === 'Class') {
    const instanceClass = state.env.classes.get('Instance');
    if (instanceClass !== undefined) return instanceClass;
  }

  return undefined;
};

const inferSignalWaitReturnType = (signalType: LuauType): LuauType => {
  if (signalType.kind !== 'Table') return AnyType;

  const connectProp = signalType.properties.get('Connect');
  if (connectProp === undefined || connectProp.type.kind !== 'Function') return AnyType;

  const connectParams = connectProp.type.params;
  if (connectParams.length === 0) return AnyType;

  const callbackParam = connectParams[0];
  if (callbackParam === undefined || callbackParam.type.kind !== 'Function') return AnyType;

  return callbackParam.type.params[0]?.type ?? NilType;
};

const methodCorrections = new Map(
  Object.entries({
    'connect': 'Connect',
    'disconnect': 'Disconnect',
    'wait': 'Wait',
    'once': 'Once',
    'destroy': 'Destroy',
    'clone': 'Clone',
    'getchildren': 'GetChildren',
    'getdescendants': 'GetDescendants',
    'findfirstchild': 'FindFirstChild',
    'findfirstchildofclass': 'FindFirstChildOfClass',
    'findfirstchildwhichisa': 'FindFirstChildWhichIsA',
    'findfirstancestor': 'FindFirstAncestor',
    'findfirstancestorofclass': 'FindFirstAncestorOfClass',
    'findfirstancestorwhichisa': 'FindFirstAncestorWhichIsA',
    'waitforchild': 'WaitForChild',
    'isa': 'IsA',
    'isancestorof': 'IsAncestorOf',
    'isdescendantof': 'IsDescendantOf',
    'getattribute': 'GetAttribute',
    'setattribute': 'SetAttribute',
    'getattributes': 'GetAttributes',
    'getpropertychangedsignal': 'GetPropertyChangedSignal',
    'getattributechangedsignal': 'GetAttributeChangedSignal',
    'setprimarypartcframe': 'SetPrimaryPartCFrame',
    'getprimarypartcframe': 'GetPrimaryPartCFrame',
    'moveto': 'MoveTo',
    'tweenposition': 'TweenPosition',
    'tweensize': 'TweenSize',
    'tweensizeandposition': 'TweenSizeAndPosition',
    'play': 'Play',
    'stop': 'Stop',
    'pause': 'Pause',
    'resume': 'Resume',
    'fire': 'Fire',
    'invoke': 'Invoke',
    'fireserver': 'FireServer',
    'fireclient': 'FireClient',
    'fireallclients': 'FireAllClients',
    'invokeserver': 'InvokeServer',
    'invokeclient': 'InvokeClient',
  }),
);

const inferMethodCallExpression = (state: CheckerState, expr: MethodCallExpression): LuauType => {
  const objectType = resolveObjectType(state, inferExpression(state, expr.object));

  for (const arg of expr.args) inferExpression(state, arg);

  const specialReturnType = inferSpecialMethodReturnType(state, objectType, expr.method.name, expr.args);
  if (specialReturnType !== undefined) return specialReturnType;

  if (objectType.kind === 'Union')
    for (const memberType of objectType.types) {
      if (memberType.kind === 'Primitive' && memberType.name === 'nil') continue;
      const resolved = resolveType(memberType, state.env.classes);
      if (resolved.kind === 'Class') {
        const method = lookupClassMethod(resolved, expr.method.name);
        if (method !== undefined) {
          if (method.deprecated === true) {
            const message =
              method.deprecationMessage !== undefined
                ? `'${expr.method.name}' is deprecated. ${method.deprecationMessage}`
                : `'${expr.method.name}' is deprecated.`;
            addDiagnostic(state, message, expr.method.range, 'warning', 'W001', ['deprecated']);
          }
          return resolveType(method.func.returnType, state.env.classes);
        }
        const prop = lookupClassProperty(resolved, expr.method.name);
        if (prop !== undefined && prop.type.kind === 'Function')
          return resolveType(prop.type.returnType, state.env.classes);
      }
      if (resolved.kind === 'Table') {
        const prop = resolved.properties.get(expr.method.name);
        if (prop !== undefined && prop.type.kind === 'Function')
          return resolveType(prop.type.returnType, state.env.classes);
      }
    }

  if (objectType.kind === 'Class') {
    const method = lookupClassMethod(objectType, expr.method.name);
    if (method !== undefined) {
      if (method.deprecated === true) {
        const message =
          method.deprecationMessage !== undefined
            ? `'${expr.method.name}' is deprecated. ${method.deprecationMessage}`
            : `'${expr.method.name}' is deprecated.`;
        addDiagnostic(state, message, expr.method.range, 'warning', 'W001', ['deprecated']);
      }
      return resolveType(method.func.returnType, state.env.classes);
    }

    const prop = lookupClassProperty(objectType, expr.method.name);
    if (prop !== undefined && prop.type.kind === 'Function') {
      if (prop.deprecated === true) {
        const message =
          prop.deprecationMessage !== undefined
            ? `'${expr.method.name}' is deprecated. ${prop.deprecationMessage}`
            : `'${expr.method.name}' is deprecated.`;
        addDiagnostic(state, message, expr.method.range, 'warning', 'W001', ['deprecated']);
      }
      return resolveType(prop.type.returnType, state.env.classes);
    }
  }

  if (objectType.kind === 'Table') {
    const prop = objectType.properties.get(expr.method.name);
    if (prop !== undefined && prop.type.kind === 'Function') {
      if (expr.method.name === 'Wait') return inferSignalWaitReturnType(objectType);
      return resolveType(prop.type.returnType, state.env.classes);
    }
  }

  if (objectType.kind === 'Any') return AnyType;

  if (objectType.kind === 'Error') return objectType;

  if (objectType.kind === 'Primitive' && objectType.name === 'string') {
    const stringLib = lookupStateSymbol(state, 'string');
    if (stringLib !== undefined && stringLib.type.kind === 'Table') {
      const method = stringLib.type.properties.get(expr.method.name);
      if (method !== undefined && method.type.kind === 'Function')
        return resolveType(method.type.returnType, state.env.classes);
    }
  }

  if (objectType.kind === 'Literal' && objectType.baseType === 'string') {
    const stringLib = lookupStateSymbol(state, 'string');
    if (stringLib !== undefined && stringLib.type.kind === 'Table') {
      const method = stringLib.type.properties.get(expr.method.name);
      if (method !== undefined && method.type.kind === 'Function')
        return resolveType(method.type.returnType, state.env.classes);
    }
  }

  const lowercaseName = expr.method.name.toLowerCase();
  const correction = methodCorrections.get(lowercaseName);
  if (correction !== undefined && expr.method.name !== correction) {
    addDiagnostic(
      state,
      `'${expr.method.name}' should be '${correction}'. Luau is case-sensitive.`,
      expr.method.range,
      'warning',
      'W002',
    );
    if (objectType.kind === 'Class') {
      const correctMethod = lookupClassMethod(objectType, correction);
      if (correctMethod !== undefined) return resolveType(correctMethod.func.returnType, state.env.classes);
    }
    if (objectType.kind === 'Table') {
      const correctProp = objectType.properties.get(correction);
      if (correctProp !== undefined && correctProp.type.kind === 'Function')
        return resolveType(correctProp.type.returnType, state.env.classes);
    }
    return AnyType;
  }

  if (state.env.mode === 'strict' && shouldReportDiagnostic(state, expr.method.range))
    addDiagnostic(
      state,
      `Method '${expr.method.name}' does not exist on type '${typeToString(objectType)}'`,
      expr.method.range,
      'error',
      'E008',
    );
  return createErrorType(`method '${expr.method.name}' not found`);
};

const inferIndexExpression = (state: CheckerState, expr: IndexExpression): LuauType => {
  const objectType = resolveObjectType(state, inferExpression(state, expr.object));
  const indexType = inferExpression(state, expr.index);

  if (objectType.kind === 'Table' && objectType.indexer !== undefined)
    return resolveType(objectType.indexer.valueType, state.env.classes);

  if (objectType.kind === 'Table' && indexType.kind === 'Literal' && indexType.baseType === 'string') {
    const prop = objectType.properties.get(indexType.value);
    if (prop !== undefined) return resolveType(prop.type, state.env.classes);
  }

  if (objectType.kind === 'Class') {
    if (indexType.kind === 'Literal' && indexType.baseType === 'string') {
      const prop = lookupClassProperty(objectType, indexType.value);
      if (prop !== undefined) return resolveType(prop.type, state.env.classes);
    }
    if (isInstanceDerived(objectType)) {
      const instanceClass = state.env.classes.get('Instance');
      if (instanceClass !== undefined) return instanceClass;
    }
  }

  if (objectType.kind === 'Any') return AnyType;

  if (objectType.kind === 'Error') return objectType;

  return AnyType;
};

const propertyCorrections = new Map(
  Object.entries({
    'children': { 'correct': 'GetChildren', 'message': "Use 'GetChildren()' method instead of 'children' property." },
    'parent': { 'correct': 'Parent', 'message': "Use 'Parent' (capitalized) instead of 'parent'." },
    'name': { 'correct': 'Name', 'message': "Use 'Name' (capitalized) instead of 'name'." },
    'classname': { 'correct': 'ClassName', 'message': "Use 'ClassName' (capitalized) instead of 'classname'." },
    'position': { 'correct': 'Position', 'message': "Use 'Position' (capitalized) instead of 'position'." },
    'cframe': { 'correct': 'CFrame', 'message': "Use 'CFrame' (capitalized) instead of 'cframe'." },
    'size': { 'correct': 'Size', 'message': "Use 'Size' (capitalized) instead of 'size'." },
    'color': { 'correct': 'Color', 'message': "Use 'Color' (capitalized) instead of 'color'." },
    'transparency': {
      'correct': 'Transparency',
      'message': "Use 'Transparency' (capitalized) instead of 'transparency'.",
    },
    'visible': { 'correct': 'Visible', 'message': "Use 'Visible' (capitalized) instead of 'visible'." },
    'enabled': { 'correct': 'Enabled', 'message': "Use 'Enabled' (capitalized) instead of 'enabled'." },
    'anchored': { 'correct': 'Anchored', 'message': "Use 'Anchored' (capitalized) instead of 'anchored'." },
    'cancollide': { 'correct': 'CanCollide', 'message': "Use 'CanCollide' (capitalized) instead of 'cancollide'." },
    'value': { 'correct': 'Value', 'message': "Use 'Value' (capitalized) instead of 'value'." },
    'text': { 'correct': 'Text', 'message': "Use 'Text' (capitalized) instead of 'text'." },
  }),
);

const inferMemberExpression = (state: CheckerState, expr: MemberExpression): LuauType => {
  const objectType = resolveObjectType(state, inferExpression(state, expr.object));

  if (objectType.kind === 'Table') {
    const prop = objectType.properties.get(expr.property.name);
    if (prop !== undefined) return resolveType(prop.type, state.env.classes);

    if (objectType.indexer !== undefined) return resolveType(objectType.indexer.valueType, state.env.classes);
  }

  if (objectType.kind === 'Class') {
    const prop = lookupClassProperty(objectType, expr.property.name);
    if (prop !== undefined) {
      if (prop.deprecated === true) {
        const message =
          prop.deprecationMessage !== undefined
            ? `'${expr.property.name}' is deprecated. ${prop.deprecationMessage}`
            : `'${expr.property.name}' is deprecated.`;
        addDiagnostic(state, message, expr.property.range, 'warning', 'W001', ['deprecated']);
      }
      return resolveType(prop.type, state.env.classes);
    }

    const method = lookupClassMethod(objectType, expr.property.name);
    if (method !== undefined) {
      if (method.deprecated === true) {
        const message =
          method.deprecationMessage !== undefined
            ? `'${expr.property.name}' is deprecated. ${method.deprecationMessage}`
            : `'${expr.property.name}' is deprecated.`;
        addDiagnostic(state, message, expr.property.range, 'warning', 'W001', ['deprecated']);
      }
      return method.func;
    }

    let currentClass: ClassType | undefined = objectType;
    while (currentClass !== undefined) {
      const commonChildType = COMMON_CHILDREN.get(currentClass.name)?.get(expr.property.name);
      if (commonChildType !== undefined) {
        const childClass = state.env.classes.get(commonChildType);
        if (childClass !== undefined) return childClass;
        return { 'kind': 'TypeReference', 'name': commonChildType };
      }
      currentClass = currentClass.superclass;
    }

    if (isInstanceDerived(objectType)) {
      const instanceClass = state.env.classes.get('Instance');
      if (instanceClass !== undefined) return instanceClass;
      return AnyType;
    }

    const lowercaseName = expr.property.name.toLowerCase();
    const correction = propertyCorrections.get(lowercaseName);
    if (correction !== undefined && expr.property.name !== correction.correct) {
      const correctProp = lookupClassProperty(objectType, correction.correct);
      const correctMethod = lookupClassMethod(objectType, correction.correct);
      if (correctProp !== undefined || correctMethod !== undefined) {
        addDiagnostic(state, correction.message, expr.property.range, 'warning', 'W002');
        if (correctProp !== undefined) return resolveType(correctProp.type, state.env.classes);
        if (correctMethod !== undefined) return correctMethod.func;
      }
    }
  }

  if (objectType.kind === 'Any') return AnyType;

  if (objectType.kind === 'Error') return objectType;

  if (state.env.mode === 'strict' && shouldReportDiagnostic(state, expr.property.range))
    addDiagnostic(
      state,
      `Property '${expr.property.name}' does not exist on type '${typeToString(objectType)}'`,
      expr.property.range,
      'error',
      'E009',
    );
  return createErrorType(`property '${expr.property.name}' not found`);
};

const inferIfExpression = (
  state: CheckerState,
  expr: {
    condition: Expression;
    thenExpr: Expression;
    elseifExprs: ReadonlyArray<{ condition: Expression; thenExpr: Expression }>;
    elseExpr: Expression;
    range: NodeRange;
  },
): LuauType => {
  inferExpression(state, expr.condition);
  const thenType = inferExpression(state, expr.thenExpr);

  let resultType = thenType;
  const ctx = getCovariantContext(state.env.mode);

  for (const clause of expr.elseifExprs) {
    inferExpression(state, clause.condition);
    const clauseType = inferExpression(state, clause.thenExpr);
    resultType = commonType(resultType, clauseType, ctx);
  }

  const elseType = inferExpression(state, expr.elseExpr);
  return commonType(resultType, elseType, ctx);
};

const resolveTypeAnnotation = (state: CheckerState, annotation: TypeAnnotation): LuauType => {
  switch (annotation.kind) {
    case 'TypeReference':
      return resolveTypeReference(state, annotation);

    case 'TypeLiteral':
      switch (annotation.baseType) {
        case 'string':
          return createStringLiteral(annotation.value);
        case 'boolean':
          return createBooleanLiteral(annotation.value);
        case 'number':
          return createNumberLiteral(annotation.value);
      }

    case 'FunctionType': {
      const params: FunctionParam[] = annotation.params.map(p => ({
        'name': p.name,
        'type': resolveTypeAnnotation(state, p.type),
        'optional': false,
      }));
      const returnType = resolveTypeAnnotation(state, annotation.returnType);
      if (annotation.thisType === undefined)
        return createFunctionType(params, returnType, { 'isVariadic': annotation.isVariadic });
      return createFunctionType(params, returnType, {
        'thisType': resolveTypeAnnotation(state, annotation.thisType),
        'isVariadic': annotation.isVariadic,
      });
    }

    case 'TableType': {
      const properties = new Map<string, PropertyType>();
      for (const prop of annotation.properties)
        properties.set(prop.name, {
          'type': resolveTypeAnnotation(state, prop.type),
          'readonly': prop.isReadonly,
          'optional': false,
        });
      if (annotation.indexer === undefined) return createTableType(properties);
      return createTableType(properties, {
        'indexer': {
          'keyType': resolveTypeAnnotation(state, annotation.indexer.keyType),
          'valueType': resolveTypeAnnotation(state, annotation.indexer.valueType),
        },
      });
    }

    case 'UnionType':
      return createUnionType(annotation.types.map(t => resolveTypeAnnotation(state, t)));

    case 'IntersectionType':
      return { 'kind': 'Intersection', 'types': annotation.types.map(t => resolveTypeAnnotation(state, t)) };

    case 'OptionalType':
      return createUnionType([resolveTypeAnnotation(state, annotation.type), NilType]);

    case 'TypeofType':
      return inferExpression(state, annotation.expression);

    case 'VariadicType':
      return { 'kind': 'Variadic', 'type': resolveTypeAnnotation(state, annotation.type) };

    case 'ParenthesizedType':
      return resolveTypeAnnotation(state, annotation.type);

    case 'ErrorType':
      return { 'kind': 'Error', 'message': annotation.message };

    default:
      return AnyType;
  }
};

const resolveTypeReference = (
  state: CheckerState,
  ref: {
    name: string;
    module: string | undefined;
    typeArgs: ReadonlyArray<TypeAnnotation> | undefined;
    range: NodeRange;
  },
): LuauType => {
  if (ref.module !== undefined) {
    const binding = lookupStateSymbol(state, ref.module);
    const exported = binding === undefined ? undefined : state.modules?.get(binding)?.getExportedTypes()?.get(ref.name);
    if (exported !== undefined) return exported;
    if (ref.module === 'Enum') {
      const enumType = state.env.enums.get(ref.name);
      if (enumType !== undefined) return enumType;
    }
    if (state.env.mode === 'strict')
      addDiagnostic(state, `Unknown type '${ref.module}.${ref.name}'`, ref.range, 'error', 'E010');
    return AnyType;
  }

  switch (ref.name) {
    case 'nil':
      return NilType;
    case 'boolean':
      return BooleanType;
    case 'number':
      return NumberType;
    case 'string':
      return StringType;
    case 'thread':
      return { 'kind': 'Primitive', 'name': 'thread' };
    case 'buffer':
      return { 'kind': 'Primitive', 'name': 'buffer' };
    case 'vector':
      return { 'kind': 'Primitive', 'name': 'vector' };
    case 'any':
      return AnyType;
    case 'unknown':
      return { 'kind': 'Unknown' };
    case 'never':
      return NeverType;
  }

  const alias = lookupStateTypeAlias(state, ref.name);
  if (alias !== undefined) return alias;

  const classType = state.env.classes.get(ref.name);
  if (classType !== undefined) return classType;

  const enumType = state.env.enums.get(ref.name);
  if (enumType !== undefined) return enumType;

  if (state.env.mode === 'strict') addDiagnostic(state, `Unknown type '${ref.name}'`, ref.range, 'error', 'E010');

  return AnyType;
};
