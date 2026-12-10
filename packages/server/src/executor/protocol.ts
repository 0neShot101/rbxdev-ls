import { isBoolean, isObject, isString } from '@utils/guards';

import type {
  ChildrenResultMessage,
  ClientMessage,
  CloneInstanceResultMessage,
  ConnectedMessage,
  CreateInstanceResultMessage,
  DeleteInstanceResultMessage,
  ExecuteResultMessage,
  GameTreeMessage,
  LogMessage,
  ModuleInterfaceMessage,
  PropertiesResultMessage,
  ProxyHandshakeMessage,
  ProxyMessage,
  ProxyStatusChangeMessage,
  ProxyWelcomeMessage,
  RemoteSpyBlockEntry,
  RemoteSpyMessage,
  RemoteSpyPolicyMessage,
  ReparentInstanceResultMessage,
  RuntimeErrorMessage,
  ScriptSourceResultMessage,
  SetPropertyResultMessage,
  SetRemoteSpyBlockListResultMessage,
  SetRemoteSpyEnabledResultMessage,
  SetRemoteSpyFilterResultMessage,
  SetScriptSourceResultMessage,
  TeleportToResultMessage,
  JsonValue,
} from '@typings/protocol';

/**
 * Decodes a WebSocket text frame.
 * @param data - Frame payload as delivered by `ws`.
 */
export const frameText = (data: Buffer | string): string => (Buffer.isBuffer(data) ? data.toString('utf-8') : data);

const isNumber = (value: unknown): value is number => typeof value === 'number';
const isArray = (value: unknown): value is ReadonlyArray<JsonValue> => Array.isArray(value);
const isJsonValue = (value: unknown): value is JsonValue =>
  value === null || isString(value) || isNumber(value) || isBoolean(value) || isObject(value);
const isClientType = (value: unknown): value is 'executor' | 'studio' => value === 'executor' || value === 'studio';
const isLogLevel = (value: unknown): value is LogMessage['level'] =>
  value === 'info' || value === 'warn' || value === 'error';
const isStatus = (value: unknown): value is ProxyStatusChangeMessage['status'] =>
  value === 'connected' || value === 'disconnected';

const hasStringType = (value: unknown): value is { readonly type: string } =>
  isObject(value) && 'type' in value && isString(value.type);

const hasType = <Name extends string>(value: unknown, name: Name): value is { readonly 'type': Name } =>
  isObject(value) && 'type' in value && value.type === name;

const isResult = <Name extends string>(
  value: unknown,
  name: Name,
): value is { readonly 'type': Name; readonly id: string; readonly success: boolean; readonly error?: string } =>
  hasType(value, name) &&
  'id' in value &&
  isString(value.id) &&
  'success' in value &&
  isBoolean(value.success) &&
  ('error' in value === false || value.error === undefined || isString(value.error));

/** Type guard for the initial connected handshake message; executors without a reported version omit it. */
export const isConnectedMessage = (value: unknown): value is ConnectedMessage =>
  hasType(value, 'connected') &&
  'executorName' in value &&
  isString(value.executorName) &&
  ('version' in value === false || value.version === undefined || isString(value.version)) &&
  ('clientType' in value === false || value.clientType === undefined || isClientType(value.clientType));

/** Type guard for an execute result message; its result may be any JSON value and its error is structured. */
export const isExecuteResultMessage = (value: unknown): value is ExecuteResultMessage =>
  hasType(value, 'executeResult') &&
  'id' in value &&
  isString(value.id) &&
  'success' in value &&
  isBoolean(value.success) &&
  ('result' in value === false || value.result === undefined || isJsonValue(value.result)) &&
  ('error' in value === false || value.error === undefined || isObject(value.error));

/** Type guard for a game tree snapshot message. */
export const isGameTreeMessage = (value: unknown): value is GameTreeMessage =>
  hasType(value, 'gameTree') && 'data' in value && isArray(value.data);

/** Type guard for a runtime error notification message. */
export const isRuntimeErrorMessage = (value: unknown): value is RuntimeErrorMessage =>
  hasType(value, 'runtimeError') && 'error' in value && isObject(value.error);

/** Type guard for a console log message (print/warn/error). */
export const isLogMessage = (value: unknown): value is LogMessage =>
  hasType(value, 'log') &&
  'level' in value &&
  isLogLevel(value.level) &&
  'message' in value &&
  isString(value.message) &&
  ('stack' in value === false || value.stack === undefined || isString(value.stack)) &&
  'timestamp' in value &&
  isNumber(value.timestamp);

/** Type guard for a properties result message. */
export const isPropertiesResultMessage = (value: unknown): value is PropertiesResultMessage =>
  isResult(value, 'propertiesResult') &&
  ('properties' in value === false || value.properties === undefined || isArray(value.properties));
/** Type guard for a module interface result message. */
export const isModuleInterfaceMessage = (value: unknown): value is ModuleInterfaceMessage =>
  isResult(value, 'moduleInterface') &&
  ('interface' in value === false || value.interface === undefined || isObject(value.interface));
/** Type guard for a set property result message. */
export const isSetPropertyResultMessage = (value: unknown): value is SetPropertyResultMessage =>
  isResult(value, 'setPropertyResult');
/** Type guard for a teleport result message. */
export const isTeleportToResultMessage = (value: unknown): value is TeleportToResultMessage =>
  isResult(value, 'teleportToResult');
/** Type guard for a delete instance result message. */
export const isDeleteInstanceResultMessage = (value: unknown): value is DeleteInstanceResultMessage =>
  isResult(value, 'deleteInstanceResult');
/** Type guard for a reparent instance result message. */
export const isReparentInstanceResultMessage = (value: unknown): value is ReparentInstanceResultMessage =>
  isResult(value, 'reparentInstanceResult');
/** Type guard for a children result message. */
export const isChildrenResultMessage = (value: unknown): value is ChildrenResultMessage =>
  isResult(value, 'childrenResult') &&
  ('children' in value === false || value.children === undefined || isArray(value.children));
/** Type guard for a script source result message. */
export const isScriptSourceResultMessage = (value: unknown): value is ScriptSourceResultMessage =>
  isResult(value, 'scriptSourceResult') &&
  ('source' in value === false || value.source === undefined || isString(value.source)) &&
  ('scriptType' in value === false || value.scriptType === undefined || isString(value.scriptType));
/** Type guard for a create instance result message. */
export const isCreateInstanceResultMessage = (value: unknown): value is CreateInstanceResultMessage =>
  isResult(value, 'createInstanceResult') &&
  ('instanceName' in value === false || value.instanceName === undefined || isString(value.instanceName));
/** Type guard for a clone instance result message. */
export const isCloneInstanceResultMessage = (value: unknown): value is CloneInstanceResultMessage =>
  isResult(value, 'cloneInstanceResult') &&
  ('cloneName' in value === false || value.cloneName === undefined || isString(value.cloneName));
const isRemoteSpySource = (value: unknown): value is 'game' | 'executor' | 'both' =>
  value === 'game' || value === 'executor' || value === 'both';

/** Type guard for a set remote spy enabled result message. */
export const isSetRemoteSpyEnabledResultMessage = (value: unknown): value is SetRemoteSpyEnabledResultMessage =>
  isResult(value, 'setRemoteSpyEnabledResult') &&
  ('enabled' in value === false || value.enabled === undefined || isBoolean(value.enabled)) &&
  ('source' in value === false || value.source === undefined || isRemoteSpySource(value.source));
/** Type guard for a set remote spy filter result message. */
export const isSetRemoteSpyFilterResultMessage = (value: unknown): value is SetRemoteSpyFilterResultMessage =>
  isResult(value, 'setRemoteSpyFilterResult');
/** Type guard for a set remote spy block list result message. */
export const isSetRemoteSpyBlockListResultMessage = (value: unknown): value is SetRemoteSpyBlockListResultMessage =>
  isResult(value, 'setRemoteSpyBlockListResult');
/** Type guard for a set script source result message. */
export const isSetScriptSourceResultMessage = (value: unknown): value is SetScriptSourceResultMessage =>
  isResult(value, 'setScriptSourceResult');

/** Type guard for a remote spy call capture message. */
export const isRemoteSpyMessage = (value: unknown): value is RemoteSpyMessage =>
  hasType(value, 'remoteSpy') && 'call' in value && isObject(value.call);

const isClientMessage = (value: unknown): value is ClientMessage => {
  if (hasStringType(value) === false) return false;

  switch (value.type) {
    case 'connected':
      return isConnectedMessage(value);
    case 'executeResult':
      return isExecuteResultMessage(value);
    case 'gameTree':
      return isGameTreeMessage(value);
    case 'runtimeError':
      return isRuntimeErrorMessage(value);
    case 'log':
      return isLogMessage(value);
    case 'propertiesResult':
      return isPropertiesResultMessage(value);
    case 'moduleInterface':
      return isModuleInterfaceMessage(value);
    case 'setPropertyResult':
      return isSetPropertyResultMessage(value);
    case 'teleportToResult':
      return isTeleportToResultMessage(value);
    case 'deleteInstanceResult':
      return isDeleteInstanceResultMessage(value);
    case 'reparentInstanceResult':
      return isReparentInstanceResultMessage(value);
    case 'childrenResult':
      return isChildrenResultMessage(value);
    case 'scriptSourceResult':
      return isScriptSourceResultMessage(value);
    case 'createInstanceResult':
      return isCreateInstanceResultMessage(value);
    case 'cloneInstanceResult':
      return isCloneInstanceResultMessage(value);
    case 'setRemoteSpyEnabledResult':
      return isSetRemoteSpyEnabledResultMessage(value);
    case 'setRemoteSpyFilterResult':
      return isSetRemoteSpyFilterResultMessage(value);
    case 'setRemoteSpyBlockListResult':
      return isSetRemoteSpyBlockListResultMessage(value);
    case 'setScriptSourceResult':
      return isSetScriptSourceResultMessage(value);
    case 'remoteSpy':
      return isRemoteSpyMessage(value);
    default:
      return false;
  }
};
const isProxyWelcome = (value: unknown): value is ProxyWelcomeMessage =>
  hasType(value, 'proxyWelcome') &&
  'isConnected' in value &&
  isBoolean(value.isConnected) &&
  ('executorName' in value === false || value.executorName === undefined || isString(value.executorName)) &&
  ('clientType' in value === false || value.clientType === undefined || isClientType(value.clientType));

const isProxyStatusChange = (value: unknown): value is ProxyStatusChangeMessage =>
  hasType(value, 'proxyStatusChange') &&
  'status' in value &&
  isStatus(value.status) &&
  ('executorName' in value === false || value.executorName === undefined || isString(value.executorName)) &&
  ('clientType' in value === false || value.clientType === undefined || isClientType(value.clientType));

const isProxyMessage = (value: unknown): value is ProxyMessage => isProxyWelcome(value) || isProxyStatusChange(value);

const isProxyHandshake = (value: unknown): value is ProxyHandshakeMessage => hasType(value, 'proxyHandshake');

const decode = <Message>(data: string, guard: (value: unknown) => value is Message): Message | undefined => {
  try {
    const parsed: unknown = JSON.parse(data);
    return guard(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/** Parses one WebSocket frame sent by an executor or Studio client; undefined when it is not a known message. */
export const parseClientMessage = (data: string): ClientMessage | undefined => decode(data, isClientMessage);

/** Parses one frame sent by a primary bridge to its proxy; undefined for forwarded client traffic. */
export const parseProxyMessage = (data: string): ProxyMessage | undefined => decode(data, isProxyMessage);

/** Parses one WebSocket frame on a proxy connection into a proxy control message or forwarded client message. */
export const parseProxyOrClientMessage = (data: string): ProxyMessage | ClientMessage | undefined => {
  try {
    const parsed: unknown = JSON.parse(data);
    if (hasStringType(parsed) === false) return undefined;
    if (parsed.type === 'proxyWelcome') return isProxyWelcome(parsed) ? parsed : undefined;
    if (parsed.type === 'proxyStatusChange') return isProxyStatusChange(parsed) ? parsed : undefined;
    return isClientMessage(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/** Parses the first frame of a new connection; defined only when the peer is a proxy bridge. */
export const parseProxyHandshake = (data: string): ProxyHandshakeMessage | undefined => decode(data, isProxyHandshake);
const isRemoteSpyBlockType = (value: unknown): value is RemoteSpyBlockEntry['type'] =>
  value === 'path' || value === 'name';

const isRemoteSpyBlockEntry = (value: unknown): value is RemoteSpyBlockEntry =>
  isObject(value) && 'type' in value && isRemoteSpyBlockType(value.type) && 'value' in value && isString(value.value);

const isRemoteSpyBlockList = (value: unknown): value is ReadonlyArray<RemoteSpyBlockEntry> =>
  Array.isArray(value) && value.every(isRemoteSpyBlockEntry);

const isRemoteSpyPolicyMessage = (value: unknown): value is RemoteSpyPolicyMessage =>
  isObject(value) &&
  'id' in value &&
  isString(value.id) &&
  ((hasType(value, 'setRemoteSpyEnabled') &&
    'enabled' in value &&
    isBoolean(value.enabled) &&
    ('source' in value === false || value.source === undefined || isRemoteSpySource(value.source))) ||
    (hasType(value, 'setRemoteSpyFilter') && 'filter' in value && isString(value.filter)) ||
    (hasType(value, 'setRemoteSpyBlockList') && 'blocks' in value && isRemoteSpyBlockList(value.blocks)));
/** Parses a frame a proxy forwards to the executor; defined only for Remote Spy policy requests. */
export const parseRemoteSpyPolicyMessage = (data: string): RemoteSpyPolicyMessage | undefined =>
  decode(data, isRemoteSpyPolicyMessage);
