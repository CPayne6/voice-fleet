'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const repo = path.resolve(__dirname, '../..');

function generateCatalog(dir, deviceOrigin, ownerOrigin, refresh = false, reviewSharing = false) {
  const url = new URL(deviceOrigin);
  if (url.protocol !== 'https:' || url.hostname !== '127.0.0.1' || !url.port || url.origin !== deviceOrigin)
    throw Error('Expected a local Fleet device origin');
  const owner = new URL(ownerOrigin);
  if (owner.protocol !== 'https:' || owner.hostname !== '127.0.0.1' || !owner.port || owner.origin !== ownerOrigin || ownerOrigin === deviceOrigin)
    throw Error('Expected a separate local Fleet owner origin');
  const certPath = path.join(dir, 'cert.pem');
  if (!fs.lstatSync(certPath).isFile()) throw Error('Invalid local certificate');
  const cert = new crypto.X509Certificate(fs.readFileSync(certPath));
  if (!cert.checkIP('127.0.0.1') || Date.parse(cert.validTo) <= Date.now()) throw Error('Invalid local certificate');
  const spki = crypto.createHash('sha256').update(cert.publicKey.export({type:'spki', format:'der'})).digest('base64');
  const catalog = refresh ? fs.mkdtempSync(path.join(dir, 'catalog-')) : path.join(dir, 'catalog');
  const plugin = path.join(catalog, 'packages', 'fleet-connect');
  const tracked = execFileSync('git', ['ls-files', '-z', '--', 'packages/fleet-connect'], {cwd:repo, encoding:'utf8'});
  for (const name of tracked.split('\0').filter(Boolean)) {
    if (name === 'packages/fleet-connect/fleet-service.json') continue;
    const destination = path.join(catalog, name);
    fs.mkdirSync(path.dirname(destination), {recursive:true});
    fs.copyFileSync(path.join(repo, name), destination);
  }

  const read = name => JSON.parse(fs.readFileSync(path.join(plugin, name)));
  const write = (name, data) => fs.writeFileSync(path.join(plugin, name), JSON.stringify(data, null, 2) + '\n');
  const sourceVersion = read('plugin.json').version;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(sourceVersion);
  if (!match) throw Error('Unsupported plugin version');
  const version = match[1]+'.'+match[2]+'.'+(Number(match[3])+1)+'-dev.'+Date.now();
  for (const f of ['plugin.json', '.claude-plugin/plugin.json']) {
    const manifest = read(f);
    if (manifest.version !== sourceVersion) throw Error('Plugin versions differ');
    write(f, {...manifest, version});
  }
  const entry = path.join(plugin, 'plugin-server.cjs');
  const source = fs.readFileSync(entry, 'utf8');
  const versionMarker = "version: '" + sourceVersion + "'";
  const marker = '  validateBrowser(url, kind);';
  if (!source.includes(versionMarker) || !source.includes(marker)) throw Error('Unsupported plugin server');
  // Only this generated dev copy uses the temporary Chrome profile, from the first request.
  fs.writeFileSync(entry, source.replace(versionMarker, "version: '" + version + "'")
    .replace(marker, marker + "\n  return require('./dev-browser.cjs').open(url, kind);"));
  fs.copyFileSync(path.join(__dirname, 'dev-browser.cjs'), path.join(plugin, 'dev-browser.cjs'));
  write('dev-browser.json', {
    chrome: process.env.FLEET_DEV_CHROME || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome'),
    profile: path.join(dir, 'chrome-profile'), spki, ownerOrigin
  });
  for (const name of ['mcp.json', '.mcp.json']) {
    const manifest = read(name);
    manifest.mcpServers['fleet-connect'].env = {NODE_EXTRA_CA_CERTS:certPath, FLEET_DEVICE_ORIGIN:deviceOrigin,
      ...(reviewSharing ? {FLEET_REVIEW_SHARING:'1'} : {})};
    write(name, manifest);
  }
  for (const name of ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json']) {
    fs.mkdirSync(path.dirname(path.join(catalog, name)), {recursive:true});
    fs.copyFileSync(path.join(repo, name), path.join(catalog, name));
  }
  return catalog;
}
module.exports = {generateCatalog};
