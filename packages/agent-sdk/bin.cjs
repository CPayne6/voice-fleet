#!/usr/bin/env node
'use strict';
if (process.argv.includes('--help')) { console.log('Usage: fleet-agent enroll|claim|run /absolute/private-config.json'); }
else require('./index.cjs').main().catch(() => { console.error('Paired agent unavailable. Check local configuration and authorization.'); process.exitCode = 1; });
