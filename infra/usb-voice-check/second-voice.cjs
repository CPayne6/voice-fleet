'use strict';
// Accept only in-memory synthetic PCM from the sibling opt-in PowerShell check.
const {transcribe}=require('../../apps/voice/dist/audio');
const {fixtureCommand}=require('./bridge.cjs');
(async()=>{const chunks=[];let size=0;for await(const chunk of process.stdin){size+=chunk.length;if(size>480000)throw Error('Synthetic input too large');chunks.push(chunk);}if(!size||size%2)throw Error('Invalid synthetic input');const bytes=Buffer.concat(chunks),samples=new Int16Array(size/2+9600);for(let i=0;i<size/2;i++)samples[i+4800]=bytes.readInt16LE(i*2);const text=await transcribe(samples);if(fixtureCommand(text)?.kind!=='status')throw Error('Status not recognized');console.log('PASS: second local synthetic voice resolved to status.');})().catch(()=>{console.error('Second synthetic voice check failed.');process.exitCode=1;});
