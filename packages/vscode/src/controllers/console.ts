import * as fs from 'fs';
import * as path from 'path';

import { window, workspace } from 'vscode';

import type { ExtensionContext } from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import type { ConsoleController } from '@typings/controllers';

const SERVICE_DIRS = {
  'ServerScriptService': 'src/server',
  'ServerStorage': 'src/server/storage',
  'ReplicatedStorage': 'src/shared',
  'ReplicatedFirst': 'src/client/first',
  'StarterPlayer': 'src/client',
  'StarterPlayerScripts': 'src/client',
  'StarterCharacterScripts': 'src/client/character',
  'StarterGui': 'src/client/gui',
  'StarterPack': 'src/client/starterpack',
} satisfies Record<string, string>;

const isServiceWithDir = (name: string): name is keyof typeof SERVICE_DIRS =>
  Object.prototype.hasOwnProperty.call(SERVICE_DIRS, name);

const STACK_PATTERNS: ReadonlyArray<RegExp> = [/Script '([^']+)',?\s*Line (\d+)/i, /((?:game\.)?[\w.]+):(\d+)/];

const MAX_PATH_CACHE_ENTRIES = 500;

/**
 * Creates the Roblox console: its output channel, log formatting and source-stack mapping.
 * @param context - Extension context that owns the channel.
 * @param client - Language client delivering `custom/log` notifications.
 * @returns The debug logger shared with other controllers.
 */
export const createConsole = (context: ExtensionContext, client: LanguageClient): ConsoleController => {
  const debugLoggingEnabled = workspace.getConfiguration('rbxdev-ls').get<boolean>('debugLogs', false);

  const log = (message: string): void => {
    if (debugLoggingEnabled === false) return;
    console.log(message);
  };

  const outputChannel = window.createOutputChannel('Roblox Console');
  context.subscriptions.push(outputChannel);

  const resolvedPathCache = new Map<string, string | null>();
  context.subscriptions.push(workspace.onDidChangeWorkspaceFolders(() => resolvedPathCache.clear()));

  const cacheResolvedPath = (key: string, value: string | null): void => {
    if (resolvedPathCache.size >= MAX_PATH_CACHE_ENTRIES) {
      const oldest = resolvedPathCache.keys().next();
      if (oldest.done === false) resolvedPathCache.delete(oldest.value);
    }
    resolvedPathCache.set(key, value);
  };

  const toFilePath = (robloxPath: string, line?: number): string => {
    const withLine = (value: string): string => (line !== undefined ? `${value}:${line}` : value);

    const cached = resolvedPathCache.get(robloxPath);
    if (cached !== undefined) return withLine(cached ?? robloxPath);

    const workspaceFolders = workspace.workspaceFolders;
    if (workspaceFolders === undefined || workspaceFolders.length === 0) return withLine(robloxPath);

    const pathParts = robloxPath.replace(/^game\./, '').split('.');
    const service = pathParts[0];
    if (service === undefined) return withLine(robloxPath);

    const basePath = isServiceWithDir(service) ? SERVICE_DIRS[service] : undefined;
    if (basePath === undefined) {
      cacheResolvedPath(robloxPath, null);
      return withLine(robloxPath);
    }

    const scriptPath = pathParts.slice(1).join('/');
    for (const folder of workspaceFolders) {
      const workspaceRoot = folder.uri.fsPath;
      const candidates = [
        path.join(workspaceRoot, basePath, `${scriptPath}.server.luau`),
        path.join(workspaceRoot, basePath, `${scriptPath}.client.luau`),
        path.join(workspaceRoot, basePath, `${scriptPath}.luau`),
        path.join(workspaceRoot, basePath, `${scriptPath}.lua`),
        path.join(workspaceRoot, basePath, scriptPath, 'init.server.luau'),
        path.join(workspaceRoot, basePath, scriptPath, 'init.client.luau'),
        path.join(workspaceRoot, basePath, scriptPath, 'init.luau'),
        path.join(workspaceRoot, basePath, scriptPath, 'init.lua'),
      ];

      for (const filePath of candidates)
        if (fs.existsSync(filePath)) {
          cacheResolvedPath(robloxPath, filePath);
          return withLine(filePath);
        }
    }

    cacheResolvedPath(robloxPath, null);
    return withLine(robloxPath);
  };

  const formatStackLine = (stackLine: string): string => {
    for (const pattern of STACK_PATTERNS) {
      const match = stackLine.match(pattern);
      if (match !== null && match[1] !== undefined && match[2] !== undefined) {
        const robloxPath = match[1];
        const line = parseInt(match[2], 10);
        const filePath = toFilePath(robloxPath, line);

        return stackLine.replace(`${robloxPath}:${line}`, filePath);
      }
    }

    return stackLine;
  };

  client.onNotification('custom/log', (log: { level: string; message: string; stack?: string; timestamp: number }) => {
    const prefix = log.level === 'error' ? '[ERROR]' : log.level === 'warn' ? '[WARN]' : '[INFO]';
    const timestamp = new Date(log.timestamp * 1000).toLocaleTimeString();

    const lines = [`${timestamp} ${prefix} ${formatStackLine(log.message)}`];

    if (log.stack !== undefined) {
      const stackLines = log.stack.split('\n');
      for (const line of stackLines) lines.push(formatStackLine(line));
    }

    outputChannel.appendLine(lines.join('\n'));

    if (log.level === 'error') outputChannel.show(true);
  });
  return { log };
};
