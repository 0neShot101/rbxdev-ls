import { createTypeEnvironment } from '@analyzer/environment';
import { installBuiltins } from '@definitions/builtins';
import { installInstanceConstructors } from '@definitions/constructors/instances';
import { installMathConstructors } from '@definitions/constructors/math';
import { installValueConstructors } from '@definitions/constructors/values';
import { createDataTypeInstances } from '@definitions/dataTypes';
import { loadDefinitions } from '@definitions/loader';
import { addLuarmorGlobals } from '@definitions/luarmor';
import { addLuraphGlobals } from '@definitions/luraph';
import { collectClassCatalogues, convertRobloxApiToTypes } from '@definitions/roblox';
import { installRoots } from '@definitions/roots';
import { installSettings } from '@definitions/settings';
import { getDefaultSuncApi, installSunc } from '@definitions/sunc';
import { installVector } from '@definitions/vector';
import { once } from '@utils/once';
import type { GlobalEnvironment, LoadedDefinitions } from '@typings/definitions';
import type { TypeEnvironment } from '@typings/environment';
import type { ClassType, LuauType } from '@typings/types';

const publishGlobals = (globals: ReadonlyMap<string, LuauType>, classes?: Map<string, ClassType>): TypeEnvironment => {
  const env = createTypeEnvironment('strict', classes);
  for (const [name, type] of globals)
    env.globalScope.symbols.set(name, {
      'kind': 'Global',
      'declarationLocation': undefined,
      'docComment': undefined,
      name,
      type,
      'mutable': false,
    });

  return env;
};

/** Builds the complete global environment by combining Roblox, standard library, and executor API definitions. */
export const buildGlobalEnvironment = (definitions?: LoadedDefinitions): GlobalEnvironment => {
  const loaded = definitions ?? loadDefinitions();
  const converted =
    loaded.roblox === undefined
      ? {
          'classes': new Map<string, ClassType>(),
          'enums': new Map<string, LuauType>(),
          'dataTypes': createDataTypeInstances(),
        }
      : convertRobloxApiToTypes(loaded.roblox);

  const globals = new Map<string, LuauType>();
  installRoots(globals, converted.classes, converted.enums);
  installMathConstructors(globals);
  installInstanceConstructors(globals);
  installValueConstructors(globals);
  installSettings(globals);
  installVector(globals);
  installBuiltins(globals);
  installSunc(globals, loaded.sunc ?? getDefaultSuncApi());

  const env = publishGlobals(globals, converted.classes);
  for (const [name, type] of converted.dataTypes) env.globalScope.types.set(name, type);

  addLuarmorGlobals(env);
  addLuraphGlobals(env);
  const catalogues = once(() => collectClassCatalogues(loaded.roblox));
  return {
    env,
    'robloxClasses': converted.classes,
    'robloxEnums': converted.enums,
    'robloxDataTypes': converted.dataTypes,
    get 'robloxDocs'() {
      return loaded.robloxDocs;
    },
    get 'luauDocs'() {
      return loaded.luauDocs;
    },
    get 'serviceNames'() {
      return catalogues().serviceNames;
    },
    get 'creatableClasses'() {
      return catalogues().creatableClasses;
    },
  };
};

/** Creates a minimal global environment with only the Luau builtins, standard libraries and legacy globals. */
export const createEmptyGlobalEnvironment = (): GlobalEnvironment => {
  const globals = new Map<string, LuauType>();
  installBuiltins(globals);
  return {
    'env': publishGlobals(globals),
    'robloxClasses': new Map(),
    'robloxEnums': new Map(),
    'robloxDataTypes': new Map(),
    ...collectClassCatalogues(undefined),
  };
};
