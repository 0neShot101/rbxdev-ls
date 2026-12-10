import type { LiveGameModel, LiveGameModelHandle, MutableLiveGameModel } from '@typings/bridge';
import type { GameTreeNode } from '@typings/protocol';
import type { Mutable } from '@typings/types';

const childrenIndex = new WeakMap<GameTreeNode, Map<string, GameTreeNode>>();

const getChildrenMap = (node: GameTreeNode): Map<string, GameTreeNode> => {
  const cached = childrenIndex.get(node);
  if (cached !== undefined) return cached;
  const map = new Map<string, GameTreeNode>();
  if (node.children !== undefined) for (const child of node.children) map.set(child.name, child);
  childrenIndex.set(node, map);
  return map;
};

const findNode = (root: GameTreeNode, path: ReadonlyArray<string>, startIndex: number): GameTreeNode | undefined => {
  let current: GameTreeNode = root;
  for (let i = startIndex; i < path.length; i++) {
    const segment = path[i];
    if (segment === undefined || current.children === undefined) return undefined;
    const child = getChildrenMap(current).get(segment);
    if (child === undefined) return undefined;
    current = child;
  }
  return current;
};

const collectDescendantNames = (node: GameTreeNode, names: Set<string>): void => {
  if (node.children === undefined) return;
  for (const child of node.children) {
    names.add(child.name);
    collectDescendantNames(child, names);
  }
};

/** Creates a new live game model instance for tracking the Roblox game tree structure. */
export const createLiveGameModel = (): LiveGameModelHandle => {
  const state: MutableLiveGameModel = {
    'isConnected': false,
    'lastUpdate': 0,
    'services': new Map(),
  };
  let descendantNames: Set<string> | undefined;

  const getNode = (path: string[]): GameTreeNode | undefined => {
    if (path.length === 0) return undefined;

    const serviceName = path[0];
    if (serviceName === undefined) return undefined;

    if (serviceName === 'game') {
      const actualService = path[1];
      if (actualService === undefined) return undefined;
      const service = state.services.get(actualService);
      if (service === undefined) return undefined;
      return findNode(service, path, 2);
    }

    const service = state.services.get(serviceName);
    if (service === undefined) return undefined;
    return findNode(service, path, 1);
  };

  const getChildren = (path: string[]): ReadonlyMap<string, GameTreeNode> | undefined => {
    if (path.length === 0) return state.services;
    const node = getNode(path);
    if (node === undefined) return undefined;
    return getChildrenMap(node);
  };

  const hasDescendantName = (name: string): boolean => {
    if (state.isConnected === false || state.services.size === 0) return false;
    if (descendantNames === undefined) {
      const names = new Set<string>();
      for (const service of state.services.values()) collectDescendantNames(service, names);
      descendantNames = names;
    }
    return descendantNames.has(name);
  };

  const update = (nodes: GameTreeNode[]): void => {
    state.services.clear();
    for (const node of nodes) state.services.set(node.name, node);
    descendantNames = undefined;
    state.lastUpdate = Date.now();
  };

  const setConnected = (connected: boolean): void => {
    state.isConnected = connected;
    if (connected === false) {
      state.services.clear();
      descendantNames = undefined;
      state.lastUpdate = 0;
    }
  };

  const clear = (): void => {
    state.services.clear();
    descendantNames = undefined;
    state.lastUpdate = 0;
  };

  const mergeChildren = (path: ReadonlyArray<string>, children: GameTreeNode[]): void => {
    if (path.length === 0) return;

    const serviceName = path[0];
    if (serviceName === undefined) return;

    const service = state.services.get(serviceName);
    if (service === undefined) return;

    const targetNode = findNode(service, path, 1);
    if (targetNode === undefined) return;

    const target: Mutable<GameTreeNode> = targetNode;
    target.children = children;
    delete target.hasChildren;
    childrenIndex.delete(targetNode);
    descendantNames = undefined;
  };

  const model: LiveGameModel = {
    get 'isConnected'() {
      return state.isConnected;
    },
    get 'lastUpdate'() {
      return state.lastUpdate;
    },
    get 'services'() {
      return state.services;
    },
    getNode,
    getChildren,
    hasDescendantName,
  };

  return { model, update, mergeChildren, setConnected, clear };
};
