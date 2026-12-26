'use strict';
const { issue } = require('../claude-existing.cjs');
let data = '', oversized = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { data += chunk; if (Buffer.byteLength(data) > 32768) { oversized = true; data = ''; process.stdin.destroy(); } });
process.stdin.on('error', () => {});
process.stdin.on('end', () => {
  if (oversized) return;
  try {
    const updatedInput = issue(JSON.parse(data));
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName:'PreToolUse', updatedInput } }));
  } catch { /* The tool fails closed when no valid proof is supplied. */ }
});
