import type { GameTreeNode, LogEntry } from 'rbxdev-server';

import type { SerializedGameTreeNode } from '@mcp/types/tools';

const INDENT_CACHE = new Map<number, string>();

const getIndent = (depth: number): string => {
  let prefix = INDENT_CACHE.get(depth);
  if (prefix === undefined) {
    prefix = '  '.repeat(depth);
    INDENT_CACHE.set(depth, prefix);
  }
  return prefix;
};

const appendGameTreeLines = (node: GameTreeNode, indent: number, lines: string[]): void => {
  const suffix = node.hasChildren === true && (node.children === undefined || node.children.length === 0) ? ' [+]' : '';
  lines.push(`${getIndent(indent)}${node.name} (${node.className})${suffix}`);

  if (node.children !== undefined && node.children.length > 0)
    for (const child of node.children) appendGameTreeLines(child, indent + 1, lines);
};

/**
 * Formats a game tree node as an indented human-readable text tree.
 * @param node - The game tree node to format.
 * @param indent - The current indentation depth (defaults to 0).
 * @returns A multi-line string representing the node and its children.
 */
export const formatGameTreeNode = (node: GameTreeNode, indent: number = 0): string => {
  const lines: string[] = [];
  appendGameTreeLines(node, indent, lines);
  return lines.join('\n');
};

/**
 * Serializes a game tree node to a plain JSON-safe object for structured output.
 * @param node - The game tree node to serialize.
 * @returns A plain object with name, className, and optional children.
 */
export const serializeGameTreeNode = (node: GameTreeNode): SerializedGameTreeNode => {
  const serialized: SerializedGameTreeNode = { 'name': node.name, 'className': node.className };
  if (node.hasChildren === true) serialized.hasChildren = true;
  if (node.children !== undefined) serialized.children = node.children.map(serializeGameTreeNode);
  return serialized;
};

/**
 * Formats a log entry as a timestamped string with level and message.
 * @param entry - The log entry to format.
 * @returns A formatted string like "12:34:56.789 [WARN] message".
 */
export const formatLogEntry = (entry: LogEntry): string => {
  const time = new Date(entry.timestamp).toISOString().slice(11, 23);
  return `${time} [${entry.level.toUpperCase()}] ${entry.message}${entry.stack !== undefined ? `\n${entry.stack}` : ''}`;
};

/**
 * Formats all service nodes into a single text tree string.
 * @param services - The map of service name to game tree node.
 * @returns A newline-separated string of all formatted service trees.
 */
export const formatServicesTree = (services: ReadonlyMap<string, GameTreeNode>): string => {
  const lines: string[] = [];
  for (const [, node] of services) appendGameTreeLines(node, 0, lines);
  return lines.join('\n');
};
