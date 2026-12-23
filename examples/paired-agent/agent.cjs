'use strict';
// Backward-compatible entry point; implementation lives in the installable SDK.
const sdk = require('../../packages/agent-sdk');
module.exports = sdk;
if (require.main === module) sdk.main().catch(() => { console.error('Paired agent unavailable. Check local configuration and authorization.'); process.exitCode = 1; });
