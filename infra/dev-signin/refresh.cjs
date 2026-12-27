'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {generateCatalog} = require('./catalog.cjs');
const input = process.argv[2];
if (!input || !path.isAbsolute(input) || process.argv.length !== 3)
  throw Error('Supply the absolute temporary catalog path printed by the running development server');
const catalog = fs.realpathSync(input);
const dir = path.dirname(catalog);
if (path.basename(catalog) !== 'catalog' || !/^fleet-local-dev-[a-zA-Z0-9]{6}$/.test(path.basename(dir)) ||
    path.relative(fs.realpathSync(os.tmpdir()), path.dirname(dir)) !== '')
  throw Error('Expected the original temporary local Fleet catalog');
const manifest = JSON.parse(fs.readFileSync(path.join(catalog, 'packages', 'fleet-connect', 'mcp.json')));
const env = manifest.mcpServers['fleet-connect'].env;
if (path.relative(path.join(dir, 'cert.pem'), env.NODE_EXTRA_CA_CERTS) !== '') throw Error('Unexpected certificate path');
const {ownerOrigin} = JSON.parse(fs.readFileSync(path.join(catalog, 'packages', 'fleet-connect', 'dev-browser.json')));
if (!ownerOrigin) throw Error('Start a new development server to enable direct approval');
console.log('Refreshed catalog:', generateCatalog(dir, env.FLEET_DEVICE_ORIGIN, ownerOrigin, true, env.FLEET_REVIEW_SHARING==='1'));
