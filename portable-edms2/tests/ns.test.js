const {test}=require('node:test');const assert=require('node:assert');const {load}=require('./helpers/load');
const E=load(['core/ns.js']);
test('daysBetween',()=>{assert.equal(E.util.daysBetween('2026-11-30','2026-12-06'),6);assert.equal(E.util.daysBetween('2026-03-28','2026-03-30'),2);});
test('isIsoDate',()=>{assert.ok(E.util.isIsoDate('2026-02-28'));assert.ok(!E.util.isIsoDate('2026-02-30'));assert.ok(!E.util.isIsoDate('28/02/2026'));});
test('naturalCompare',()=>{assert.equal(['DOC-10','doc-2','DOC-1'].sort(E.util.naturalCompare).join(),'DOC-1,doc-2,DOC-10');});
test('uid unique',()=>{const s=new Set();for(let i=0;i<1000;i++)s.add(E.util.uid('d'));assert.equal(s.size,1000);});
test('bus',()=>{let got;const off=E.bus.on('x',p=>got=p);E.bus.emit('x',5);off();E.bus.emit('x',6);assert.equal(got,5);});
