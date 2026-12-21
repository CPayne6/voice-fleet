'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');

function command(executable, args, interactive = false) {
  const result = spawnSync(executable, args, { encoding:'utf8', stdio:interactive ? ['inherit','inherit','inherit'] : ['ignore','pipe','pipe'], windowsHide:!interactive });
  if (result.error || result.status !== 0) throw Error('Android SDK tool failed');
  return result.stdout || '';
}
function signing(options, run = command) {
  const { apk, output, keystore, alias, checksum, packageName, versionCode, cert, aapt2, apksigner } = options;
  for (const item of [apk,output,keystore,aapt2,apksigner]) if (typeof item !== 'string' || !path.isAbsolute(item) || item.includes('\0')) throw Error('Use absolute paths');
  if (path.resolve(apk) === path.resolve(output) || path.resolve(keystore) === path.resolve(output)) throw Error('Output must differ from inputs');
  if (![alias,checksum,packageName,versionCode,cert].every(value => typeof value === 'string') || !/^[a-f0-9]{64}$/i.test(checksum) || !/^[a-f0-9]{64}$/i.test(cert) || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName) || !/^[1-9]\d{0,9}$/.test(versionCode) || !/^[A-Za-z0-9_.-]{1,100}$/.test(alias)) throw Error('Invalid expected metadata');
  if (fs.realpathSync(path.dirname(output)) !== path.resolve(path.dirname(output))) throw Error('Output directory must not contain symlinks');
  const fd = fs.openSync(apk, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let input;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 200 * 1024 * 1024) throw Error('Input APK too large or not a regular file');
    input = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < input.length) {
      const count = fs.readSync(fd, input, length, input.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw Error('Input APK changed while reading');
    input = input.subarray(0,length);
  } finally { fs.closeSync(fd); }
  if (createHash('sha256').update(input).digest('hex') !== checksum.toLowerCase()) throw Error('Input checksum mismatch');
  function identity(file) {
    const info = run(aapt2,['dump','badging',file]);
    const match = /^package: name='([^']+)' versionCode='(\d+)'/m.exec(info);
    if (!match || match[1] !== packageName || match[2] !== versionCode) throw Error('APK package or version mismatch');
  }

  const sidecar = output + '.sha256';
  for (const target of [output,sidecar]) {
    try { fs.lstatSync(target); throw Error('Output already exists'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const directory = fs.mkdtempSync(path.join(path.dirname(output), '.fleet-sign-'));
  try {
    fs.chmodSync(directory,0o700);
    const original = path.join(directory, 'input.apk');
    fs.writeFileSync(original,input,{flag:'wx',mode:0o600});
    identity(original);
    const temp = path.join(directory, 'signed.apk');
    // Omit password options: apksigner prompts on its controlling terminal.
    run(apksigner,['sign','--ks',keystore,'--ks-key-alias',alias,'--out',temp,original],true);
    identity(temp);
    // API 24 is the first version that uses v2. Include it to verify both schemes.
    const verify = run(apksigner,['verify','--min-sdk-version','24','--verbose','--print-certs',temp]);
    const fingerprints = [...verify.matchAll(/Signer #\d+ certificate SHA-256 digest:\s*([a-f0-9:]+)/gi)].map(x=>x[1].replaceAll(':','').toLowerCase());
    if (fingerprints.length !== 1 || fingerprints[0] !== cert.toLowerCase() || !/Verified using v2 scheme[^:]*:\s*true/i.test(verify) || !/Verified using v3 scheme[^:]*:\s*true/i.test(verify)) throw Error('Signature or certificate mismatch');
    const data = fs.readFileSync(temp);
    const hash = createHash('sha256').update(data).digest('hex');
    const staged = path.join(directory, randomBytes(12).toString('hex'));
    fs.writeFileSync(staged,data,{flag:'wx',mode:0o600});
    const stagedHash = path.join(directory,'checksum');
    fs.writeFileSync(stagedHash,`${hash}  ${path.basename(output)}\n`,{flag:'wx',mode:0o600});
    let linked = false;
    try {
      fs.linkSync(staged,output); linked = true;
      fs.linkSync(stagedHash,sidecar);
    } catch (error) { if (linked) fs.unlinkSync(output); throw error; }
    return {sha256:hash,packageName,versionCode,certificateSha256:cert.toLowerCase()};
  } finally { fs.rmSync(directory,{recursive:true,force:true}); }
}
module.exports = { signing };
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 9) throw Error('Usage: node local-sign.cjs APK OUTPUT KEYSTORE ALIAS INPUT_SHA256 PACKAGE VERSION_CODE CERT_SHA256 AAPT2_APKSIGNER_DIR');
    const [apk,output,keystore,alias,checksum,packageName,versionCode,cert,tools] = args;
    if (!path.isAbsolute(tools)) throw Error('SDK tools directory must be absolute');
    const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') : null;
    if (!java || !path.isAbsolute(java)) throw Error('Set JAVA_HOME to an installed Java runtime');
    const signerJar = path.join(tools,'lib','apksigner.jar');
    const signer = (exe, toolArgs, interactive) => exe === signerJar ? command(java,['-jar',signerJar,...toolArgs],interactive) : command(exe,toolArgs,interactive);
    const result = signing({apk,output,keystore,alias,checksum,packageName,versionCode,cert,aapt2:path.join(tools,process.platform==='win32'?'aapt2.exe':'aapt2'),apksigner:signerJar},signer);
    console.log(JSON.stringify(result));
  } catch (error) { console.error('Signing failed: '+error.message); process.exitCode=1; }
}
