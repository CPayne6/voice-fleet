import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hostedOrigin,appLinkFilter} from './app-links.mjs'
test('hosted origin is canonical and app links are restricted to its device path',()=>{
 assert.equal(hostedOrigin(''),null)
 assert.equal(hostedOrigin('https://fleet.example.test'),'https://fleet.example.test')
 assert.match(appLinkFilter('https://fleet.example.test'),/android:autoVerify="true"/)
 assert.match(appLinkFilter('https://fleet.example.test'),/android:host="fleet.example.test" android:path="\/device"/)
 for(const bad of ['http://fleet.example.test','https://fleet.example.test/','https://user@fleet.example.test','https://fleet.example.test:444','https://fleet.example.test/a','https://fleet.example.test?x=1','https://fleet.example.test#x','https://*.example.test','https://localhost']) assert.throws(()=>hostedOrigin(bad))
})
