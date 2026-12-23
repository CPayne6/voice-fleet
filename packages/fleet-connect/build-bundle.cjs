'use strict';
// Fleet's dependency-free SDK is bundled at pack time; the source remains canonical.
const fs=require('node:fs');const path=require('node:path');const dir=path.join(__dirname,'vendor');fs.mkdirSync(dir,{recursive:true});fs.copyFileSync(path.join(__dirname,'..','agent-sdk','index.cjs'),path.join(dir,'agent-sdk.cjs'));
