'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');

const host = '127.0.0.1';
const simulation = { mode: 'simulation', protocol: 'fleet-usb-fixture-v1' };
const maxBodyBytes = 8192;

function portFromArgs(args) {
  if (!args.length) return 3215;
  if (args.length === 2 && args[0] === '--port' && /^\d{1,5}$/.test(args[1]) && Number(args[1]) <= 65535) {
    return Number(args[1]);
  }
  throw Error('Usage: pnpm demo:usb [--port <0–65535>]');
}

function allowed(req) {
  const name = host + ':' + req.socket.localPort;
  const names = req.headersDistinct.host;
  const origins = req.headersDistinct.origin;
  return names?.length === 1 && names[0] === name &&
    (!origins || (origins.length === 1 && origins[0] === 'http://' + name));
}

async function replyToTranscript(req, res, ask) {
  const parts = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > maxBodyBytes) return res.set('Connection', 'close').status(413).json({ error: 'request_too_large' });
    parts.push(part);
  }
  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  } catch { /* Reject malformed JSON and invalid UTF-8. */ }
  const text = payload?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
    return res.status(400).json({ error: 'invalid_command' });
  }
  return res.json({ reply: await ask(text) });
}

async function main(port) {
  // Proxy mode is configured by Node before this script runs. Refuse it instead
  // of assuming that deleting HTTP_PROXY will undo an active proxy dispatcher.
  if (process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy') ||
      process.env.NODE_OPTIONS?.includes('--use-env-proxy')) throw Error('Disable Node proxy mode for the USB simulation');
  for (const name of Object.keys(process.env)) {
    if (/^(PG|FLEET_|LIVEKIT_|CF_ACCESS_)/i.test(name)) delete process.env[name];
  }
  const { PGlite } = require('../apps/control/node_modules/@electric-sql/pglite');
  const { migrate } = require('../apps/control/dist/database');
  const { JobStore } = require('../apps/control/dist/jobs');
  const { createApp } = require('../apps/control/dist/main');
  const { backend, connect } = require('./demo-sessions.cjs');
  const page = readFileSync(path.join(__dirname, 'demo-usb.html'));
  const script = readFileSync(path.join(__dirname, 'demo-usb-browser.js'));
  const db = new PGlite();
  const cloud = backend('cloud', 'fixture/cloud-1', 'running');
  const lab = backend('lab', 'fixture/lab-1', 'running');
  const backends = [cloud, lab];
  let app;
  let io;
  let closing;

  function close() {
    return closing ??= Promise.allSettled([
      (async () => {
        try { await io?.close(); } finally { await app?.close(); }
      })(),
      ...backends.filter(({ server }) => server.listening).map(({ server }) =>
        new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })),
    ]).then(() => db.close());
  }

  try {
    const settings = [];
    for (const provider of backends) settings.push(await provider.start());
    delete settings[1].sessions[0].allowFollowUp;
    const ask = connect(settings);
    await migrate(sql => db.exec(sql));
    ({ app, io } = await createApp(new JobStore(db), undefined, 'disabled', undefined, (req, res, next) => {
      if (!allowed(req)) return res.sendStatus(403);
      if (req.method === 'GET') {
        if (req.path === '/fixture') return res.type('html').send(page);
        if (req.path === '/fixture.js') return res.type('js').send(script);
        if (req.path === '/api/local-fixture/info') return res.json(simulation);
        if (req.path === '/api/local-fixture/deliveries') {
          return res.json({ cloud: cloud.provider.deliveries.length, lab: lab.provider.deliveries.length });
        }
      }
      if (req.method !== 'POST' || req.path !== '/api/local-fixture/transcript') return next();
      void replyToTranscript(req, res, ask).catch(() => {
        if (!res.headersSent) res.status(500).json({ error: 'fixture_failed' });
      });
    }));
    io.engine.use((req, res, next) => {
      if (allowed(req)) next();
      else next(Error('Invalid host or origin'));
    });
    await app.listen(port, host);
    console.log('Fleet USB simulation: http://' + host + ':' + app.getHttpServer().address().port + '/fixture');
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => { void close().catch(() => { process.exitCode = 1; }); });
    }
  } catch (error) {
    await close();
    throw error;
  }
}

async function cli() {
  await main(portFromArgs(process.argv.slice(2)));
}

cli().catch(error => {
  console.error(error.code === 'EADDRINUSE' ? 'USB simulation port is already in use' : 'Could not start the Fleet USB simulation. Check the port, build, and Node proxy settings.');
  process.exitCode = 1;
});
