'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { extract } = require('./recover-patch.cjs');

test('extracts verified patch and rejects tampering, unsafe paths, overwrites and legacy files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-recover-test-'));
  try {
    const input = path.join(dir, 'input.json'), output = path.join(dir, 'out.patch');
    const patch = 'diff --git a/a b/a\n';
    const data = {version:1,project:'atlas',branch:'main',base:'a'.repeat(40),patch,patchSha256:createHash('sha256').update(patch).digest('hex'),check:'passed'};
    fs.writeFileSync(input, JSON.stringify(data));
    assert.deepEqual(extract(input,output), {base:data.base,project:'atlas',branch:'main',check:'passed'});
    assert.equal(fs.readFileSync(output,'utf8'),patch);
    if (process.platform !== 'win32') assert.equal(fs.statSync(output).mode & 0o777,0o600);
    assert.throws(() => extract(input,output));
    assert.equal(fs.readFileSync(output,'utf8'),patch);
    assert.throws(() => extract(input,dir + path.sep + '..' + path.sep + 'unsafe.patch'));
    fs.writeFileSync(input, JSON.stringify({...data,patch:'tampered'}));
    assert.throws(() => extract(input,path.join(dir,'tamper.patch')), /digest/);
    fs.writeFileSync(input, JSON.stringify({base:data.base,patch}));
    assert.throws(() => extract(input,path.join(dir,'legacy.patch')), /legacy/);
    fs.writeFileSync(input, Buffer.from([0xff]));
    assert.throws(() => extract(input,path.join(dir,'invalid.patch')), /UTF-8/);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

