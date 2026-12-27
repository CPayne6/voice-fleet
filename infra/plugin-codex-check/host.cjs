'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  cp = require('node:child_process'),
  readline = require('node:readline'),
  assert = require('node:assert/strict'),
  { once } = require('node:events');
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-host-check-')),
    repo = path.join(root, 'repo'),
    home = path.join(root, 'home');
  fs.mkdirSync(repo);
  fs.mkdirSync(home);
  const tracked = cp
    .execFileSync('git', ['ls-files', '-z'], { cwd: path.join(__dirname, '../..'), encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  for (const name of tracked) {
    if (
      name.startsWith('packages/fleet-connect/') ||
      name === '.agents/plugins/marketplace.json' ||
      name === '.claude-plugin/marketplace.json'
    ) {
      const dest = path.join(repo, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(__dirname, '../..', name), dest);
    }
  }
  const env = {};
  for (const k of ['PATH', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT'])
    if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    CODEX_HOME: home,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    CI: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost',
  });
  const run = (args) =>
    cp.execFileSync('codex', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let child;
  try {
    run(['plugin', 'marketplace', 'add', '.']);
    const installed = JSON.parse(run(['plugin', 'add', 'fleet-connect@fleet', '--json']));
    const manager = path.join(installed.installedPath, 'skills', 'fleet-manager');
    for (const file of ['SKILL.md', 'agents/openai.yaml']) {
      assert.deepEqual(fs.readFileSync(path.join(manager, file)), fs.readFileSync(path.join(repo, 'packages/fleet-connect/skills/fleet-manager', file)));
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(installed.installedPath, 'mcp.json'), 'utf8'));
    assert.equal(manifest.mcpServers['fleet-connect'].args[1], 'codex');
    const claude = JSON.parse(fs.readFileSync(path.join(installed.installedPath, '.mcp.json'), 'utf8'));
    assert.equal(claude.mcpServers['fleet-connect'].args[1], 'claude');
    child = cp.spawn('codex', ['app-server', '--listen', 'stdio://'], {
      cwd: repo,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let id = 0;
    const pending = new Map();
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const x = JSON.parse(line);
        if (pending.has(x.id)) {
          const p = pending.get(x.id);
          pending.delete(x.id);
          x.error ? p.reject(Error(x.error.message)) : p.resolve(x.result);
        }
      } catch {}
    });
    const request = (method, params) =>
      new Promise((resolve, reject) => {
        const n = ++id,
          t = setTimeout(() => reject(Error('Timed out: ' + method)), 15000);
        pending.set(n, {
          resolve: (x) => {
            clearTimeout(t);
            resolve(x);
          },
          reject: (e) => {
            clearTimeout(t);
            reject(e);
          },
        });
        child.stdin.write(JSON.stringify({ id: n, method, params }) + '\n');
      });
    await request('initialize', { clientInfo: { name: 'fleet-host-check', version: '1' }, capabilities: {} });
    child.stdin.write('{"method":"initialized","params":{}}\n');
    const skills = await request('skills/list', { cwds: [repo], forceReload: true });
    const available = skills.data.flatMap(row => row.skills);
    const profile = available.find(skill => skill.name === 'fleet-connect:fleet-manager');
    assert(profile && profile.enabled, 'Explicit manager skill missing');
    assert(available.some(skill => skill.name === 'fleet-connect:fleet-connect' && skill.enabled), 'Ordinary chat skill missing');
    console.log('PASS: installed Codex lists Fleet Manager alongside the individual chat skill.');
    const result = await request('mcpServerStatus/list', {});
    const fleet = result.data.find((x) => x.pluginId === 'fleet-connect@fleet');
    assert(fleet, 'Fleet server missing');
    assert.equal(fleet.toolsError, null);
    assert.deepEqual(Object.keys(fleet.tools).sort(), ['check_delegation', 'connect', 'delegate_to_agent', 'disconnect', 'link_this_chat', 'list_delegates', 'reply_to_phone', 'status', 'wait_for_phone']);
    const listen = fleet.tools.wait_for_phone.inputSchema.properties;
    assert.equal(listen.listenMinutes.maximum,60);
    assert.equal(listen.continueListening.type,'boolean');
    assert.equal(listen.stop.type,'boolean');
    assert.equal(fleet.tools.connect.inputSchema.properties.manager.type,'boolean');
    console.log('PASS: isolated Codex host discovered all nine Fleet tools including continuous listening and manager mode.');
  } finally {
    if (child) {
      child.stdin.end();
      child.kill();
      await Promise.race([once(child, 'exit').catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    }
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 60, retryDelay: 250 });
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
