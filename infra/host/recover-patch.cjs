'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');
const { TextDecoder } = require('node:util');

function extract(source, destination) {
  for (const item of [source, destination]) {
    if (typeof item !== 'string' || !path.isAbsolute(item) || item.includes('\0') || item.split(/[\\/]/).some(part => part === '..')) throw Error('Use absolute paths without traversal');
  }
  if (path.resolve(source) === path.resolve(destination)) throw Error('Source and destination must differ');
  const parent = path.dirname(destination);
  if (fs.realpathSync(parent) !== path.resolve(parent)) throw Error('Destination directory must not contain symlinks');
  const input = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes;
  try {
    const stat = fs.fstatSync(input);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw Error('Invalid manifest file');
    bytes = fs.readFileSync(input);
    if (bytes.length > 2 * 1024 * 1024) throw Error('Manifest too large');
  } finally { fs.closeSync(input); }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)); }
  catch { throw Error('Invalid UTF-8 manifest'); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1) throw Error('Unsupported manifest version; legacy files lack a stored digest');
  if (typeof data.base !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(data.base) ||
      !(data.project === null || (typeof data.project === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(data.project))) ||
      typeof data.branch !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}$/.test(data.branch) ||
      data.branch.includes('..') || data.branch.includes('//') || data.branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock')) ||
      typeof data.patch !== 'string' || Buffer.byteLength(data.patch, 'utf8') > 262144 || data.patch.includes('\0') ||
      !data.patch.isWellFormed() || typeof data.patchSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.patchSha256) ||
      !['passed','failed','skipped'].includes(data.check)) throw Error('Invalid manifest fields');
  const patch = Buffer.from(data.patch, 'utf8');
  const expected = Buffer.from(data.patchSha256, 'hex');
  if (!timingSafeEqual(createHash('sha256').update(patch).digest(), expected)) throw Error('Patch digest mismatch');
  const fd = fs.openSync(destination, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
  try { fs.writeFileSync(fd, patch); } finally { fs.closeSync(fd); }
  return {base:data.base, project:data.project, branch:data.branch, check:data.check};
}
module.exports = { extract };
if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw Error('Usage: node recover-patch.cjs ABSOLUTE_MANIFEST ABSOLUTE_NEW_PATCH');
    const result = extract(process.argv[2], process.argv[3]);
    console.log(JSON.stringify(result));
  } catch (error) { console.error('Recovery failed: ' + error.message); process.exitCode = 1; }
}
