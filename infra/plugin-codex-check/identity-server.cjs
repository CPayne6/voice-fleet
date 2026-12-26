'use strict';
const readline = require('node:readline'),
  fs = require('node:fs');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let x;
  try {
    x = JSON.parse(line);
  } catch {
    return;
  }
  if (x.id === undefined) return;
  let result;
  if (x.method === 'initialize')
    result = {
      protocolVersion: x.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1' },
    };
  else if (x.method === 'tools/list')
    result = {
      tools: [
        {
          name: 'listen',
          description: 'fixture',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
    };
  else if (x.method === 'tools/call') {
    fs.appendFileSync(
      process.argv[2],
      JSON.stringify({ meta: x.params._meta, arguments: x.params.arguments }) + '\n',
    );
    result = { content: [{ type: 'text', text: 'fixture received' }] };
  } else if (x.method === 'ping') result = {};
  else {
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: x.id, error: { code: -32601, message: 'Method not found' } }) +
        '\n',
    );
    return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: x.id, result }) + '\n');
});
