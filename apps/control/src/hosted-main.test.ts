import test from 'node:test';import assert from 'node:assert/strict';import {hostedConfig} from './hosted-main';
const valid={FLEET_HOSTED_OWNER_ORIGIN:'https://owner.example.invalid',FLEET_HOSTED_DEVICE_ORIGIN:'https://device.example.invalid',CF_ACCESS_TEAM:'team',CF_ACCESS_AUD:'aud',PGHOST:'localhost'};
test('hosted config requires isolated origins, Access, database and pinned device archive',()=>{
 const config=hostedConfig(valid);assert.equal(config.ownerPort,3210);assert.equal(config.devicePort,3212);assert.equal(config.connectArchive,undefined);
 assert.throws(()=>hostedConfig({...valid,FLEET_HOSTED_DEVICE_ORIGIN:valid.FLEET_HOSTED_OWNER_ORIGIN}));assert.throws(()=>hostedConfig({...valid,CF_ACCESS_TEAM:'bad/team'}));assert.throws(()=>hostedConfig({...valid,PGHOST:''}));assert.throws(()=>hostedConfig({...valid,FLEET_HOSTED_DEVICE_PORT:'3210'}));
 assert.throws(()=>hostedConfig({...valid,FLEET_CONNECT_ARCHIVE_URL:'https://owner.example.invalid/archive.tgz',FLEET_CONNECT_ARCHIVE_SHA256:'a'.repeat(64)}));assert.throws(()=>hostedConfig({...valid,FLEET_CONNECT_ARCHIVE_URL:'https://device.example.invalid/archive.tgz',FLEET_CONNECT_ARCHIVE_SHA256:'BAD'}));
 assert.deepEqual(hostedConfig({...valid,FLEET_CONNECT_ARCHIVE_URL:'https://device.example.invalid/archive.tgz',FLEET_CONNECT_ARCHIVE_SHA256:'a'.repeat(64)}).connectArchive,{url:'https://device.example.invalid/archive.tgz',sha256:'a'.repeat(64)});
 assert.throws(()=>hostedConfig({...valid,FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS:'1'}));
 assert.throws(()=>hostedConfig({...valid,FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS:'yes'}));
 assert.deepEqual(hostedConfig({...valid,FLEET_CONNECT_ARCHIVE_URL:'https://device.example.invalid/archive.tgz',FLEET_CONNECT_ARCHIVE_SHA256:'a'.repeat(64),FLEET_CONNECT_ARCHIVE_SUPPORTS_EDITS:'1'}).connectArchive,{url:'https://device.example.invalid/archive.tgz',sha256:'a'.repeat(64),supportsEdits:true});
});
