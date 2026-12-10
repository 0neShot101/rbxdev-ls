import type {
  LuauType,
  PrimitiveType,
  StringLiteralType,
  NumberLiteralType,
  BooleanLiteralType,
  FunctionType,
  FunctionParam,
  TypeParameterDef,
  TableType,
  PropertyType,
  TableIndexer,
  ClassType,
  ClassMethod,
  ClassProperty,
  EventType,
  EnumType,
  EnumItem,
  TypeVariable,
  AnyLuauType,
  UnknownLuauType,
  NeverLuauType,
  ErrorType,
  LazyType,
  Mutable,
} from '@typings/types';

/** The Luau nil primitive type. */
export const NilType: PrimitiveType = { 'kind': 'Primitive', 'name': 'nil' };
/** The Luau boolean primitive type. */
export const BooleanType: PrimitiveType = { 'kind': 'Primitive', 'name': 'boolean' };
/** The Luau number primitive type. */
export const NumberType: PrimitiveType = { 'kind': 'Primitive', 'name': 'number' };
/** The Luau string primitive type. */
export const StringType: PrimitiveType = { 'kind': 'Primitive', 'name': 'string' };
/** The Luau thread (coroutine) primitive type. */
export const ThreadType: PrimitiveType = { 'kind': 'Primitive', 'name': 'thread' };
/** The Luau buffer primitive type. */
export const BufferType: PrimitiveType = { 'kind': 'Primitive', 'name': 'buffer' };
/** The Luau vector primitive type. */
export const VectorType: PrimitiveType = { 'kind': 'Primitive', 'name': 'vector' };

/** Empty read-only property map shared by array, dictionary, and empty tables. */
export const EMPTY_PROPERTIES: ReadonlyMap<string, PropertyType> = new Map();
const EMPTY_TYPE_PARAMS: ReadonlyArray<TypeParameterDef> = [];
/** Creates a string literal type representing an exact string value. */
export const createStringLiteral = (value: string): StringLiteralType => ({
  'kind': 'Literal',
  value,
  'baseType': 'string',
});

/** Creates a number literal type representing an exact numeric value. */
export const createNumberLiteral = (value: number): NumberLiteralType => ({
  'kind': 'Literal',
  value,
  'baseType': 'number',
});

/** Creates a boolean literal type representing true or false. */
export const createBooleanLiteral = (value: boolean): BooleanLiteralType => ({
  'kind': 'Literal',
  value,
  'baseType': 'boolean',
});

/** The literal boolean type representing true. */
export const TrueLiteral = createBooleanLiteral(true);
/** The literal boolean type representing false. */
export const FalseLiteral = createBooleanLiteral(false);

/** Creates a function type with the given parameters and return type. */
export const createFunctionType = (
  params: ReadonlyArray<FunctionParam>,
  returnType: LuauType,
  options?: {
    typeParams?: ReadonlyArray<TypeParameterDef>;
    thisType?: LuauType;
    isVariadic?: boolean;
    description?: string;
    example?: string;
  },
): FunctionType => {
  const result: Mutable<FunctionType> = {
    'kind': 'Function',
    'typeParams': options?.typeParams ?? EMPTY_TYPE_PARAMS,
    'thisType': options?.thisType,
    params,
    returnType,
    'isVariadic': options?.isVariadic ?? false,
  };

  if (options?.description !== undefined) result.description = options.description;
  if (options?.example !== undefined) result.example = options.example;

  return result;
};

class LazyTableType implements TableType {
  readonly kind = 'Table';
  readonly indexer: TableIndexer | undefined;
  readonly metatable: TableType | undefined;
  readonly isArray: boolean;
  private build: (() => ReadonlyMap<string, PropertyType>) | undefined;
  private cached: ReadonlyMap<string, PropertyType> | undefined;

  constructor(
    build: () => ReadonlyMap<string, PropertyType>,
    indexer?: TableIndexer,
    metatable?: TableType,
    isArray = false,
  ) {
    this.build = build;
    this.indexer = indexer;
    this.metatable = metatable;
    this.isArray = isArray;
  }

  get properties(): ReadonlyMap<string, PropertyType> {
    if (this.cached === undefined) {
      const factory = this.build;
      this.build = undefined;
      this.cached = factory !== undefined ? factory() : EMPTY_PROPERTIES;
    }
    return this.cached;
  }
}

/** Creates a table type whose property map is built lazily on first access. */
export const createLazyTableType = (
  build: () => ReadonlyMap<string, PropertyType>,
  options?: {
    indexer?: TableIndexer;
    metatable?: TableType;
    isArray?: boolean;
  },
): TableType => new LazyTableType(build, options?.indexer, options?.metatable, options?.isArray ?? false);

/** Creates a table type with the given properties. */
export const createTableType = (
  properties: ReadonlyMap<string, PropertyType>,
  options?: {
    indexer?: TableIndexer;
    metatable?: TableType;
    isArray?: boolean;
  },
): TableType => ({
  'kind': 'Table',
  properties,
  'indexer': options?.indexer,
  'metatable': options?.metatable,
  'isArray': options?.isArray ?? false,
});

/** Lazily merges properties from `extra` onto `base`, preserving `base`'s indexer, metatable, and array flag without mutating either table. */
export const extendTableType = (base: TableType, extra: TableType): TableType =>
  new LazyTableType(
    () => new Map([...base.properties, ...extra.properties]),
    base.indexer,
    base.metatable,
    base.isArray,
  );
/** Creates an array type with the given element type. */
export const createArrayType = (elementType: LuauType): TableType => ({
  'kind': 'Table',
  'properties': EMPTY_PROPERTIES,
  'indexer': { 'keyType': NumberType, 'valueType': elementType },
  'metatable': undefined,
  'isArray': true,
});

/** Creates a dictionary type with the given key and value types. */
export const createDictionaryType = (keyType: LuauType, valueType: LuauType): TableType => ({
  'kind': 'Table',
  'properties': EMPTY_PROPERTIES,
  'indexer': { keyType, valueType },
  'metatable': undefined,
  'isArray': false,
});

/** Creates a class type with the given name and options. */
export const createClassType = (
  name: string,
  options?: {
    superclass?: ClassType;
    properties?: ReadonlyMap<string, ClassProperty>;
    methods?: ReadonlyMap<string, ClassMethod>;
    events?: ReadonlyMap<string, EventType>;
    tags?: ReadonlyArray<string>;
  },
): ClassType => ({
  'kind': 'Class',
  name,
  'superclass': options?.superclass,
  'properties': options?.properties ?? new Map(),
  'methods': options?.methods ?? new Map(),
  'events': options?.events ?? new Map(),
  'tags': options?.tags ?? [],
});

/** Creates an enum type with the given name and items. */
export const createEnumType = (name: string, items: ReadonlyMap<string, EnumItem>): EnumType => ({
  'kind': 'Enum',
  name,
  items,
});

const dedupKey = (type: LuauType): string | undefined => {
  const resolved = resolveType(type);
  switch (resolved.kind) {
    case 'Primitive':
      return `P:${resolved.name}`;
    case 'Literal':
      return `L:${resolved.baseType}:${String(resolved.value)}`;
    case 'TypeVariable':
      return `V:${resolved.id}`;
    case 'Class':
      return `C:${resolved.name}`;
    case 'Enum':
      return `E:${resolved.name}`;
    case 'TypeReference':
      return `R:${resolved.name}`;
    case 'Any':
    case 'Unknown':
    case 'Never':
      return resolved.kind;
    default:
      return undefined;
  }
};

const dedupeTypes = (types: ReadonlyArray<LuauType>, skipKind: 'Never' | 'Unknown'): LuauType[] => {
  const unique: LuauType[] = [];

  if (types.length <= 4) {
    for (let i = 0; i < types.length; i++) {
      const t = types[i];
      if (t === undefined || t.kind === skipKind) continue;
      let duplicate = false;
      for (let j = 0; j < unique.length; j++) {
        const u = unique[j];
        if (u !== undefined && (u === t || typesEqual(t, u))) {
          duplicate = true;
          break;
        }
      }
      if (duplicate === false) unique.push(t);
    }
    return unique;
  }

  const seen = new Set<string>();
  const complex: LuauType[] = [];

  for (const t of types) {
    if (t.kind === skipKind) continue;

    const key = dedupKey(t);
    if (key !== undefined) {
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(t);
      continue;
    }

    let duplicate = false;
    for (let j = 0; j < complex.length; j++) {
      const u = complex[j];
      if (u !== undefined && typesEqual(t, u)) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;
    complex.push(t);
    unique.push(t);
  }

  return unique;
};

/** Creates a union type, flattening nested unions and removing duplicates. */
export const createUnionType = (types: ReadonlyArray<LuauType>): LuauType => {
  const [first] = types;
  if (first === undefined) return NeverType;
  if (types.length === 1) return first;

  if (types.length === 2) {
    const second = types[1];
    if (second !== undefined && first.kind !== 'Union' && second.kind !== 'Union') {
      if (first.kind === 'Never') return second;
      if (second.kind === 'Never') return first;
      if (first.kind === 'Any' || second.kind === 'Any') return AnyType;
      if (first === second || typesEqual(first, second)) return first;
      return { 'kind': 'Union', 'types': [first, second] };
    }
  }

  const flattened: LuauType[] = [];
  for (const t of types)
    if (t.kind === 'Union')
      for (const member of t.types) {
        if (member.kind === 'Any') return AnyType;
        flattened.push(member);
      }
    else {
      if (t.kind === 'Any') return AnyType;
      flattened.push(t);
    }

  const unique = dedupeTypes(flattened, 'Never');

  const [only] = unique;
  if (only === undefined) return NeverType;
  if (unique.length === 1) return only;

  return { 'kind': 'Union', 'types': unique };
};

/** Creates an intersection type, flattening nested intersections. */
export const createIntersectionType = (types: ReadonlyArray<LuauType>): LuauType => {
  const [first] = types;
  if (first === undefined) return UnknownType;
  if (types.length === 1) return first;

  const flattened: LuauType[] = [];
  for (const t of types)
    if (t.kind === 'Intersection') flattened.push(...t.types);
    else flattened.push(t);

  if (flattened.some(t => t.kind === 'Never')) return NeverType;

  const unique = dedupeTypes(flattened, 'Unknown');

  const [only] = unique;
  if (only === undefined) return UnknownType;
  if (unique.length === 1) return only;

  return { 'kind': 'Intersection', 'types': unique };
};

/** Creates an optional type (T | nil). */
export const createOptionalType = (type: LuauType): LuauType => {
  if (type.kind === 'Optional') return type;
  if (type.kind === 'Any' || type.kind === 'Unknown') return type;
  if (type.kind === 'Primitive' && type.name === 'nil') return type;
  return createUnionType([type, NilType]);
};

let typeVariableIdCounter = 0;

/** Creates a new type variable with a unique ID. */
export const createTypeVariable = (name: string): TypeVariable => ({
  'kind': 'TypeVariable',
  name,
  'id': typeVariableIdCounter++,
});

/** Resets the type variable ID counter (for testing). */
export const resetTypeVariableCounter = (): void => void (typeVariableIdCounter = 0);

/** The Luau `any` type, representing a value that bypasses type checking. */
export const AnyType: AnyLuauType = { 'kind': 'Any' };
/** The Luau `unknown` type, representing a value whose type must be narrowed before use. */
export const UnknownType: UnknownLuauType = { 'kind': 'Unknown' };
/** The Luau `never` type, representing an impossible or unreachable value. */
export const NeverType: NeverLuauType = { 'kind': 'Never' };

/** Creates an error type with the given message. */
export const createErrorType = (message: string): ErrorType => ({
  'kind': 'Error',
  message,
});

/** Creates a lazy type with the given resolver function. */
export const createLazyType = (resolver: () => LuauType): LazyType => ({
  'kind': 'Lazy',
  'resolve': resolver,
  'resolved': undefined,
});

/** Resolves a lazy type, caching the result. */
export const resolveLazyType = (type: LazyType): LuauType => {
  if (type.resolved !== undefined) return type.resolved;
  type.resolved = type.resolve();
  return type.resolved;
};

/** Resolves type references and lazy types. */
export const resolveType = (type: LuauType, classes?: Map<string, ClassType>): LuauType => {
  if (type.kind !== 'Lazy' && type.kind !== 'TypeReference') return type;
  if (type.kind === 'Lazy') return resolveLazyType(type);
  if (classes !== undefined) {
    const resolved = classes.get(type.name);
    if (resolved !== undefined) return resolved;
  }
  return type;
};

/** Type guard for primitive types. */
export const isPrimitive = (type: LuauType): type is PrimitiveType => type.kind === 'Primitive';

/** Checks if type is nil. */
export const isNil = (type: LuauType): boolean => type.kind === 'Primitive' && type.name === 'nil';

/** Checks if type is boolean. */
export const isBoolean = (type: LuauType): boolean => type.kind === 'Primitive' && type.name === 'boolean';

/** Checks if type is number. */
export const isNumber = (type: LuauType): boolean => type.kind === 'Primitive' && type.name === 'number';

/** Checks if type is string. */
export const isString = (type: LuauType): boolean => type.kind === 'Primitive' && type.name === 'string';

/** Checks if type is falsy (nil or false literal). */
export const isFalsy = (type: LuauType): boolean => isNil(type) || (type.kind === 'Literal' && type.value === false);

/** Checks if type is truthy (not nil or false). */
export const isTruthy = (type: LuauType): boolean => isFalsy(type) === false;

/** Checks if type is callable (function or any). */
export const isCallable = (type: LuauType): boolean => type.kind === 'Function' || type.kind === 'Any';

/** Checks pairwise structural equality of two type lists, requiring equal length. */
export const typeListsEqual = (a: ReadonlyArray<LuauType>, b: ReadonlyArray<LuauType>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const itemA = a[i];
    const itemB = b[i];
    if (itemA === undefined || itemB === undefined || typesEqual(itemA, itemB) === false) return false;
  }
  return true;
};

/** Checks structural equality between two types. */
export const typesEqual = (a: LuauType, b: LuauType): boolean => {
  if (a === b) return true;
  const resolvedA = resolveType(a);
  const resolvedB = resolveType(b);
  if (resolvedA === resolvedB) return true;
  switch (resolvedA.kind) {
    case 'Primitive':
      return resolvedB.kind === 'Primitive' && resolvedA.name === resolvedB.name;

    case 'Literal':
      return resolvedB.kind === 'Literal' && resolvedA.value === resolvedB.value;

    case 'TypeVariable':
      return resolvedB.kind === 'TypeVariable' && resolvedA.id === resolvedB.id;

    case 'Class':
      return resolvedB.kind === 'Class' && resolvedA.name === resolvedB.name;

    case 'Enum':
      return resolvedB.kind === 'Enum' && resolvedA.name === resolvedB.name;

    case 'TypeReference':
      return resolvedB.kind === 'TypeReference' && resolvedA.name === resolvedB.name;

    case 'Any':
    case 'Unknown':
    case 'Never':
      return resolvedB.kind === resolvedA.kind;

    case 'Optional':
      return resolvedB.kind === 'Optional' && typesEqual(resolvedA.type, resolvedB.type);

    case 'Variadic':
      return resolvedB.kind === 'Variadic' && typesEqual(resolvedA.type, resolvedB.type);

    case 'Union':
      return resolvedB.kind === 'Union' && typeListsEqual(resolvedA.types, resolvedB.types);

    case 'Intersection':
      return resolvedB.kind === 'Intersection' && typeListsEqual(resolvedA.types, resolvedB.types);

    case 'Function': {
      if (resolvedB.kind !== 'Function') return false;
      if (resolvedA.params.length !== resolvedB.params.length) return false;
      if (typesEqual(resolvedA.returnType, resolvedB.returnType) === false) return false;
      for (let i = 0; i < resolvedA.params.length; i++) {
        const paramA = resolvedA.params[i];
        const paramB = resolvedB.params[i];
        if (paramA === undefined || paramB === undefined || typesEqual(paramA.type, paramB.type) === false)
          return false;
      }
      return true;
    }

    case 'Table': {
      if (resolvedB.kind !== 'Table') return false;
      if (resolvedA.properties.size !== resolvedB.properties.size) return false;
      for (const [key, prop] of resolvedA.properties) {
        const bProp = resolvedB.properties.get(key);
        if (bProp === undefined) return false;
        if (typesEqual(prop.type, bProp.type) === false) return false;
      }
      return true;
    }

    default:
      return false;
  }
};

/** Memoization cache for typeToString, keyed by type object identity. */
const typeToStringCache = new WeakMap<LuauType, string>();

/** Converts a type to its string representation. */
export const typeToString = (type: LuauType): string => {
  switch (type.kind) {
    case 'Primitive':
      return type.name;
    case 'Literal':
      return type.baseType === 'string' ? `"${type.value}"` : String(type.value);
    case 'Class':
    case 'TypeReference':
    case 'TypeVariable':
      return type.name;
    case 'Enum':
      return `Enum.${type.name}`;
    case 'Any':
      return 'any';
    case 'Unknown':
      return 'unknown';
    case 'Never':
      return 'never';
    case 'Error':
      return `<error: ${type.message}>`;
  }

  const cached = typeToStringCache.get(type);
  if (cached !== undefined) return cached;

  const resolved = resolveType(type);
  if (resolved !== type) {
    const resolvedStr = typeToString(resolved);
    typeToStringCache.set(type, resolvedStr);
    return resolvedStr;
  }

  let result: string;

  switch (resolved.kind) {
    case 'Function': {
      const params: string[] = [];
      for (const p of resolved.params) {
        const name = p.name !== undefined ? `${p.name}: ` : '';
        params.push(`${name}${typeToString(p.type)}`);
      }
      result = `(${params.join(', ')}) -> ${typeToString(resolved.returnType)}`;
      break;
    }

    case 'Table': {
      if (resolved.isArray && resolved.indexer !== undefined) result = `{${typeToString(resolved.indexer.valueType)}}`;
      else if (resolved.properties.size === 0 && resolved.indexer !== undefined)
        result = `{[${typeToString(resolved.indexer.keyType)}]: ${typeToString(resolved.indexer.valueType)}}`;
      else {
        const props: string[] = [];
        for (const [k, v] of resolved.properties) props.push(`${k}: ${typeToString(v.type)}`);
        if (resolved.indexer !== undefined)
          props.push(`[${typeToString(resolved.indexer.keyType)}]: ${typeToString(resolved.indexer.valueType)}`);
        result = `{${props.join(', ')}}`;
      }
      break;
    }

    case 'Union': {
      const parts: string[] = [];
      for (const member of resolved.types) parts.push(typeToString(member));
      result = parts.join(' | ');
      break;
    }

    case 'Intersection': {
      const parts: string[] = [];
      for (const member of resolved.types) parts.push(typeToString(member));
      result = parts.join(' & ');
      break;
    }

    case 'Optional':
      result = `${typeToString(resolved.type)}?`;
      break;

    case 'Variadic':
      result = `...${typeToString(resolved.type)}`;
      break;

    case 'Generic': {
      const args: string[] = [];
      for (const arg of resolved.typeArgs) args.push(typeToString(arg));
      result = `${typeToString(resolved.base)}<${args.join(', ')}>`;
      break;
    }

    case 'Lazy':
      result = typeToString(resolveLazyType(resolved));
      break;

    default:
      result = '<unknown>';
  }

  typeToStringCache.set(type, result);

  return result;
};
