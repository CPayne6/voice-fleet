'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');

const source = path.resolve(__dirname, '../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-claude-check-'));
const repo = path.join(root, 'repo');
const home = path.join(root, 'home');
fs.mkdirSync(repo);
fs.mkdirSync(home);
const env = {};
for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT']) {
  if (process.env[key]) env[key] = process.env[key];
}
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CI: '1',
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
  NO_PROXY: '127.0.0.1,localhost', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1',
});
const command = process.platform === 'win32' ? 'claude.exe' : 'claude';
const run = (args) => cp.execFileSync(command, args, { cwd: repo, env, encoding: 'utf8', timeout: 20000, stdio: ['ignore','pipe','pipe'] });
try {
  const files = cp.execFileSync('git', ['ls-files','-z'], {cwd:source,encoding:'utf8'}).split('\0').filter(Boolean);
  for (const name of files) {
    if (!name.startsWith('packages/fleet-connect/') && name !== '.claude-plugin/marketplace.json') continue;
    const dest = path.join(repo,name); fs.mkdirSync(path.dirname(dest),{recursive:true}); fs.copyFileSync(path.join(source,name),dest);
  }
  const version = run(['--version']).trim();
  run(['plugin','marketplace','add','./']);
  run(['plugin','install','fleet-connect@fleet','--scope','user']);
  const plugins = JSON.parse(run(['plugin','list','--json']));
  const plugin = plugins.find(item => item.id === 'fleet-connect@fleet');
  assert(plugin && plugin.enabled, 'Fleet plugin missing or disabled');
  assert.equal(plugin.mcpServers['fleet-connect'].args[1], 'claude');
  assert(path.resolve(plugin.installPath).startsWith(path.resolve(home) + path.sep), 'Install escaped disposable home');
  for (const skill of ['fleet-manager','fleet-connect']) {
    const relative = path.join('skills',skill,'SKILL.md');
    assert.deepEqual(fs.readFileSync(path.join(plugin.installPath, relative)),
      fs.readFileSync(path.join(repo,'packages/fleet-connect',relative)));
  }
  console.log('PASS: Claude installed both the manager and individual chat skills.');
  if (process.argv.includes('--profile')) {
    cp.execFileSync(process.execPath, [path.join(__dirname, 'manager.cjs')], { cwd:repo, env, stdio:'inherit', timeout:70000 });
  }
  const mcp = run(['mcp','list']);
  assert.match(mcp, /plugin:fleet-connect:fleet-connect:/);
  assert.match(mcp, /Connected/);
  assert.match(mcp, /plugin-server\.cjs[" ]+claude/);
  console.log('PASS:', version, 'installed Fleet from local marketplace; Claude MCP reports Connected.');
} catch(e) {
  console.error('FAIL', e.stderr?.toString().replaceAll(root,'<temporary>') || e.message);
  process.exitCode = 1;
} finally { fs.rmSync(root,{recursive:true,force:true,maxRetries:30,retryDelay:100}); }
