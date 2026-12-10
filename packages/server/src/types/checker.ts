import type { CallExpression, NodeRange, Statement } from '@typings/ast';
import type { GlobalEnvironment } from '@typings/definitions';
import type { ClassType, LuauType } from '@typings/types';
import type { LocalBinding, Scope, Symbol, TypeEnvironment } from '@typings/environment';
import type { IgnoreState } from '@typings/ignoreDirectives';
import type { TypeCheckMode } from '@typings/subtyping';

/** Tag indicating special diagnostic semantics for IDE rendering. */
export type DiagnosticTag = 'deprecated' | 'unnecessary';

/** Represents a type-related diagnostic message produced by the type checker. */
export interface TypeDiagnostic {
  readonly message: string;
  readonly range: NodeRange;
  readonly severity: 'error' | 'warning' | 'info' | 'hint';
  readonly code: string;
  readonly tags?: ReadonlyArray<DiagnosticTag>;
}

/** Per-statement journal captured during a check pass so an unchanged statement prefix can be replayed. */
export interface CheckerPrefixJournal {
  readonly mode: TypeCheckMode;
  readonly globals: GlobalEnvironment | undefined;
  readonly stmts: ReadonlyArray<Statement>;
  readonly diagEnds: ReadonlyArray<number>;
  readonly bindingEnds: ReadonlyArray<number>;
  readonly allSymLogEnds: ReadonlyArray<number>;
  readonly globalSymLogEnds: ReadonlyArray<number>;
  readonly globalTypeLogEnds: ReadonlyArray<number>;
  readonly exportTypeLogEnds: ReadonlyArray<number>;
  readonly safeCount: number;
  readonly allSymNames: ReadonlyArray<string>;
  readonly allSymTypes: ReadonlyArray<LuauType>;
  readonly globalSymNames: ReadonlyArray<string>;
  readonly globalSymValues: ReadonlyArray<Symbol>;
  readonly globalTypeNames: ReadonlyArray<string>;
  readonly globalTypeValues: ReadonlyArray<LuauType>;
  readonly exportTypeNames: ReadonlyArray<string>;
  readonly exportTypeValues: ReadonlyArray<LuauType>;
  readonly diagnostics: ReadonlyArray<TypeDiagnostic>;
  readonly localBindings: ReadonlyArray<LocalBinding>;
}

/** Mutable recorder used while executing `checkProgram` to build a `CheckerPrefixJournal`. */
export interface CheckerJournalRecorder {
  readonly mode: TypeCheckMode;
  readonly globals: GlobalEnvironment | undefined;
  readonly stmts: Statement[];
  readonly diagEnds: number[];
  readonly bindingEnds: number[];
  readonly allSymLogEnds: number[];
  readonly globalSymLogEnds: number[];
  readonly globalTypeLogEnds: number[];
  readonly exportTypeLogEnds: number[];
  safeCount: number;
  readonly allSymNames: string[];
  readonly allSymTypes: LuauType[];
  readonly globalSymNames: string[];
  readonly globalSymValues: Symbol[];
  readonly globalTypeNames: string[];
  readonly globalTypeValues: LuauType[];
  readonly exportTypeNames: string[];
  readonly exportTypeValues: LuauType[];
  readonly diagnostics: ReadonlyArray<TypeDiagnostic>;
  readonly localBindings: ReadonlyArray<LocalBinding>;
}

/** The result of type checking a Luau program. */
export interface TypeCheckResult {
  readonly diagnostics: ReadonlyArray<TypeDiagnostic>;
  readonly environment: TypeEnvironment;
  readonly allSymbols: ReadonlyMap<string, LuauType>;
  readonly exportedTypes: ReadonlyMap<string, LuauType> | undefined;
  readonly journal?: CheckerPrefixJournal | undefined;
}

/** A type narrowing applied to a variable within a guarded branch. */
export interface TypeNarrowing {
  readonly symbol: Symbol;
  readonly narrowedType: LuauType;
}

/** Runtime type and separate type namespace of a required module. */
export interface RequiredModule {
  readonly valueType: LuauType;
  readonly getExportedTypes: () => ReadonlyMap<string, LuauType> | undefined;
}

/** Resolves a file or DataModel path used by a require call. */
export type RequireResolver = (path: string | ReadonlyArray<string>) => RequiredModule | undefined;

/** Mutable binding slot in the checker's shadow stack so scope push/pop avoids repeated Map writes. */
export interface SymbolSlot {
  symbol: Symbol | undefined;
  scope: Scope | undefined;
}

/** Mutable state threaded through a single type-checking pass. */
export interface CheckerState {
  readonly env: TypeEnvironment;
  /** Named Roblox datatype instance types used to resolve member access on datatype references. */
  readonly dataTypes: ReadonlyMap<string, LuauType>;
  readonly diagnostics: TypeDiagnostic[];
  readonly ignoreState: IgnoreState;
  returnType: LuauType | undefined;
  isVariadic: boolean;
  narrowings: WeakMap<Scope, Map<Symbol, LuauType>> | undefined;
  narrowedScopeCount: number;
  branchWrites: Set<Symbol> | undefined;
  readonly allSymbols: Map<string, LuauType>;
  readonly requireResolver: RequireResolver | undefined;
  modules: WeakMap<CallExpression | Symbol, RequiredModule> | undefined;
  exportedTypes: Map<string, LuauType> | undefined;
  readonly baseGlobalSymbols: ReadonlyMap<string, Symbol>;
  readonly activeSlots: Map<string, SymbolSlot>;
  readonly symbolTrailSlots: SymbolSlot[];
  readonly symbolTrailPrevSym: (Symbol | undefined)[];
  readonly symbolTrailPrevScope: (Scope | undefined)[];
  readonly scopeMarks: number[];
  readonly baseGlobalTypes: ReadonlyMap<string, LuauType>;
  activeTypes: Map<string, LuauType> | undefined;
  readonly typeTrailNames: string[];
  readonly typeTrailPrev: (LuauType | undefined)[];
  readonly typeMarks: number[];
  loopDepth: number;
  readonly loopDepthStack: number[];
  journal: CheckerJournalRecorder | undefined;
}

/** Options controlling how a type-checking pass constructs its state. */
export interface CheckerOptions {
  readonly mode?: TypeCheckMode;
  /** Canonical global catalogue copied into the pass; defaults to the disk-free standalone environment. */
  readonly globals?: GlobalEnvironment;
  readonly classes?: Map<string, ClassType>;
  readonly dataTypes?: Map<string, LuauType>;
  readonly ignoreState?: IgnoreState;
  readonly requireResolver?: RequireResolver;
  readonly recordJournal?: boolean;
  readonly prefixJournal?: CheckerPrefixJournal;
  readonly prefixStatementCount?: number;
}
