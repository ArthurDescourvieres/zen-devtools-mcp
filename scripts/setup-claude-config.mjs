#!/usr/bin/env node
/**
 * Point the zen-devtools MCP server of Claude's user config at a local build.
 * Usage: setup-claude-config.mjs <path to .claude.json> <path to dist/index.js>
 * Only the zen-devtools entry changes; the previous file is kept next to it.
 */

import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const [configPath, serverPath] = process.argv.slice(2);
if (!configPath || !serverPath) {
  console.error('Usage: setup-claude-config.mjs <.claude.json> <dist/index.js>');
  process.exit(1);
}

const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};

config.mcpServers = {
  ...config.mcpServers,
  'zen-devtools': {
    type: 'stdio',
    command: 'node',
    args: [serverPath, '--connect-existing', '--marionette-port', '2828'],
    env: {},
  },
};

if (existsSync(configPath)) {
  copyFileSync(configPath, `${configPath}.before-zen-setup`);
}
const temporaryPath = `${configPath}.zen-setup.tmp`;
writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`);
renameSync(temporaryPath, configPath);
