import { resolveType, typeListsEqual } from '@analyzer/values';
import type { ClassType, FunctionType, LuauType, TableType } from '@typings/types';
import type { SubtypeContext } from '@typings/subtyping';

const defaultContext: SubtypeContext = {
  'mode': 'strict',
  'variance': 'covariant',
};

const contravariantStrict: SubtypeContext = { 'mode': 'strict', 'variance': 'contravariant' };
const contravariantNonstrict: SubtypeContext = { 'mode': 'nonstrict', 'variance': 'contravariant' };
const contravariantNocheck: SubtypeContext = { 'mode': 'nocheck', 'variance': 'contravariant' };

const getContravariantContext = (ctx: SubtypeContext): SubtypeContext => {
  if (ctx.variance === 'contravariant') return ctx;
  if (ctx.mode === 'strict') return contravariantStrict;
  return ctx.mode === 'nonstrict' ? contravariantNonstrict : contravariantNocheck;
};

/** Determines whether a type is a subtype of another type according to Luau's type system rules. */
export const isSubtype = (sub: LuauType, sup: LuauType, ctx: SubtypeContext = defaultContext): boolean => {
  if (sub === sup) return true;
  const subResolved = resolveType(sub);
  const supResolved = resolveType(sup);

  if (subResolved === supResolved) return true;
  if (supResolved.kind === 'Any' || supResolved.kind === 'Unknown') return true;
  if (subResolved.kind === 'Never' || subResolved.kind === 'Any' || subResolved.kind === 'Error') return true;

  if (subResolved.kind === 'Primitive' && supResolved.kind === 'Primitive')
    return subResolved.name === supResolved.name;
  if (subResolved.kind === 'Literal') {
    if (supResolved.kind === 'Primitive') return subResolved.baseType === supResolved.name;
    if (supResolved.kind === 'Literal')
      return subResolved.baseType === supResolved.baseType && subResolved.value === supResolved.value;
  }
  if (subResolved.kind === 'Enum' && supResolved.kind === 'Enum') return subResolved.name === supResolved.name;
  if (subResolved.kind === 'TypeVariable' && supResolved.kind === 'TypeVariable')
    return subResolved.id === supResolved.id;

  if (subResolved.kind === 'TypeReference' && supResolved.kind === 'Table') return true;
  if (subResolved.kind === 'Table' && supResolved.kind === 'TypeReference') return true;
  if (subResolved.kind === 'TypeReference' && supResolved.kind === 'TypeReference')
    if (subResolved.name === supResolved.name) return true;

  if (subResolved.kind === 'Primitive' && subResolved.name === 'nil') {
    if (supResolved.kind === 'Optional') return true;
    if (supResolved.kind === 'Union')
      for (const t of supResolved.types) if (t.kind === 'Primitive' && t.name === 'nil') return true;
  }

  if (subResolved.kind === 'Optional') {
    if (supResolved.kind === 'Optional') return isSubtype(subResolved.type, supResolved.type, ctx);
    if (supResolved.kind === 'Union') {
      let hasNil = false;
      for (const t of supResolved.types)
        if (t.kind === 'Primitive' && t.name === 'nil') {
          hasNil = true;
          break;
        }
      if (hasNil) {
        const nonNilTypes: LuauType[] = [];
        for (const t of supResolved.types) if (t.kind !== 'Primitive' || t.name !== 'nil') nonNilTypes.push(t);
        const [onlyType] = nonNilTypes;
        if (nonNilTypes.length === 1 && onlyType !== undefined) return isSubtype(subResolved.type, onlyType, ctx);
        return isSubtype(subResolved.type, { 'kind': 'Union', 'types': nonNilTypes }, ctx);
      }
    }
  }

  if (subResolved.kind === 'Union') {
    for (const t of subResolved.types) if (isSubtype(t, supResolved, ctx) === false) return false;
    return true;
  }

  if (supResolved.kind === 'Union') {
    for (const t of supResolved.types) if (isSubtype(subResolved, t, ctx)) return true;
    return false;
  }

  if (supResolved.kind === 'Intersection') {
    for (const t of supResolved.types) if (isSubtype(subResolved, t, ctx) === false) return false;
    return true;
  }

  if (subResolved.kind === 'Intersection') {
    for (const t of subResolved.types) if (isSubtype(t, supResolved, ctx)) return true;
    return false;
  }
  if (subResolved.kind === 'Literal') {
    if (supResolved.kind === 'Primitive') return subResolved.baseType === supResolved.name;
    if (supResolved.kind === 'Literal') return subResolved.value === supResolved.value;
  }

  if (subResolved.kind === 'Function' && supResolved.kind === 'Function')
    return isFunctionSubtype(subResolved, supResolved, ctx);

  if (subResolved.kind === 'Table' && supResolved.kind === 'Table')
    return isTableSubtype(subResolved, supResolved, ctx);

  if (subResolved.kind === 'Class' && supResolved.kind === 'Class') return isClassSubtype(subResolved, supResolved);

  if (ctx.mode !== 'strict' && subResolved.kind === 'Table' && supResolved.kind === 'Class')
    return isTableSubtypeOfClass(subResolved, supResolved, ctx);

  if (subResolved.kind === 'Variadic' && supResolved.kind === 'Variadic')
    return isSubtype(subResolved.type, supResolved.type, ctx);

  if (subResolved.kind === 'Generic' && supResolved.kind === 'Generic') {
    if (isSubtype(subResolved.base, supResolved.base, ctx) === false) return false;
    return typeListsEqual(subResolved.typeArgs, supResolved.typeArgs);
  }

  return false;
};

const isFunctionSubtype = (sub: FunctionType, sup: FunctionType, ctx: SubtypeContext): boolean => {
  if (isSubtype(sub.returnType, sup.returnType, ctx) === false) return false;

  if (sup.isVariadic === false && sub.params.length > sup.params.length) return false;

  const contravariantCtx = getContravariantContext(ctx);

  for (let i = 0; i < sup.params.length; i++) {
    const supParam = sup.params[i];
    if (supParam === undefined) continue;
    const subParam = sub.params[i];

    if (subParam === undefined) {
      if (supParam.optional === false && sub.isVariadic === false) return false;
      continue;
    }

    if (isSubtype(supParam.type, subParam.type, contravariantCtx) === false) return false;
  }

  if (sup.thisType !== undefined) {
    if (sub.thisType === undefined) return false;
    if (isSubtype(sup.thisType, sub.thisType, contravariantCtx) === false) return false;
  }

  return true;
};

const isTableSubtype = (sub: TableType, sup: TableType, ctx: SubtypeContext): boolean => {
  for (const [key, supProp] of sup.properties) {
    const subProp = sub.properties.get(key);

    if (subProp === undefined) {
      if (supProp.optional === false) return false;
      continue;
    }

    if (isSubtype(subProp.type, supProp.type, ctx) === false) return false;
  }

  if (sup.indexer !== undefined)
    if (sub.indexer === undefined)
      for (const [key, subProp] of sub.properties) {
        if (sup.properties.has(key)) continue;
        if (isSubtype(subProp.type, sup.indexer.valueType, ctx) === false) return false;
      }
    else {
      if (isSubtype(sub.indexer.keyType, sup.indexer.keyType, ctx) === false) return false;
      if (isSubtype(sub.indexer.valueType, sup.indexer.valueType, ctx) === false) return false;
    }

  return true;
};

const isClassSubtype = (sub: ClassType, sup: ClassType): boolean => {
  if (sub.name === sup.name) return true;

  let current: ClassType | undefined = sub.superclass;
  while (current !== undefined) {
    if (current.name === sup.name) return true;
    current = current.superclass;
  }

  return false;
};

const isTableSubtypeOfClass = (sub: TableType, sup: ClassType, ctx: SubtypeContext): boolean => {
  for (const [key, classProp] of sup.properties) {
    const tableProp = sub.properties.get(key);
    if (tableProp === undefined) return false;
    if (isSubtype(tableProp.type, classProp.type, ctx) === false) return false;
  }

  for (const [key, method] of sup.methods) {
    const tableProp = sub.properties.get(key);
    if (tableProp === undefined) return false;
    if (tableProp.type.kind !== 'Function') return false;
    if (isFunctionSubtype(tableProp.type, method.func, ctx) === false) return false;
  }

  return true;
};

/** Determines whether a source type can be assigned to a target type, including implicit coercions. */
export const isAssignable = (source: LuauType, target: LuauType, ctx: SubtypeContext = defaultContext): boolean => {
  if (isSubtype(source, target, ctx)) return true;

  if (ctx.mode === 'nonstrict') {
    const sourceResolved = resolveType(source);
    const targetResolved = resolveType(target);

    if (sourceResolved.kind === 'Primitive' && sourceResolved.name === 'number')
      if (targetResolved.kind === 'Primitive' && targetResolved.name === 'string') return true;

    const isSourceNumber =
      (sourceResolved.kind === 'Primitive' && sourceResolved.name === 'number') ||
      (sourceResolved.kind === 'Literal' && sourceResolved.baseType === 'number');
    const isTargetEnum =
      targetResolved.kind === 'Enum' ||
      (targetResolved.kind === 'TypeReference' && targetResolved.name.startsWith('Enum.'));

    if (isSourceNumber && isTargetEnum) return true;
  }

  return false;
};

/** Finds the common supertype of two types, used for type inference in conditional expressions. */
export const commonType = (a: LuauType, b: LuauType, ctx: SubtypeContext = defaultContext): LuauType => {
  if (a === b) return a;
  if (isSubtype(a, b, ctx)) return b;
  if (isSubtype(b, a, ctx)) return a;

  return { 'kind': 'Union', 'types': [a, b] };
};

/** Narrows a type based on a type guard, filtering union members to only those matching the guard. */
export const narrowType = (type: LuauType, guard: LuauType): LuauType => {
  const resolved = resolveType(type);

  if (resolved.kind === 'Union') {
    const narrowed = resolved.types.filter(t => isSubtype(t, guard, defaultContext));
    if (narrowed.length === 0) return { 'kind': 'Never' };
    const [onlyType] = narrowed;
    if (narrowed.length === 1 && onlyType !== undefined) return onlyType;
    if (narrowed.length === resolved.types.length) return resolved;
    return { 'kind': 'Union', 'types': narrowed };
  }

  if (isSubtype(resolved, guard, defaultContext)) return resolved;

  return { 'kind': 'Never' };
};

/** Removes a type from a union type, typically used for nil narrowing after truthiness checks. */
export const excludeType = (type: LuauType, excluded: LuauType): LuauType => {
  const resolved = resolveType(type);

  if (resolved.kind === 'Union') {
    const remaining = resolved.types.filter(t => isSubtype(t, excluded, defaultContext) === false);
    if (remaining.length === 0) return { 'kind': 'Never' };
    const [onlyType] = remaining;
    if (remaining.length === 1 && onlyType !== undefined) return onlyType;
    if (remaining.length === resolved.types.length) return resolved;
    return { 'kind': 'Union', 'types': remaining };
  }

  if (isSubtype(resolved, excluded, defaultContext)) return { 'kind': 'Never' };

  return resolved;
};
