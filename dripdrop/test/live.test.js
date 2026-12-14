import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { tick, HOUR, MIN, DAY, FLOW } from '../src/flow.js'
import { change } from '../src/ha.js'

process.env.TZ='America/Toronto'
const start=Date.parse('2025-01-15T15:00:00Z')
const t=(s,v)=>tick(start+s*1000,v)
test('training a cycle gives live predictions before the third burst ends, without recounting earlier fills',()=>{
  const store=new Store(':memory:')
  store.ingest({ticks:[t(0,2),t(10,0),t(60,2),t(70,0),t(120,2),t(130,0)]})
  store.edit({action:'label',t:start,label:'Washer'})
  store.ingest({ticks:[t(3600,2),t(3610,0),t(3660,2),t(3670,0),t(3720,2)]})
  const report=store.report(start+3729000)
  assert.equal(report.active.fixture,'Washer')
  assert.equal(report.today.gallons,1.967)
  store.ingest({ticks:[t(3730,0)]})
  assert.equal(store.report(start+2*HOUR).today.gallons,2)
})
test('user-marked boundaries in a constant hold do not suppress physical alerts',()=>{
  const db=new Store(':memory:')
  db.ingest({ticks:[t(0,1),t(100,0),t(180,1)]})
  db.edit({action:'label',t:start,mode:'ignore'})
  const report=db.report(start+HOUR)
  assert.ok(report.flags.continuous)
  assert.equal(report.today.fixtures.Ignored,1.667)
})
test('backfilled CSV extends the prefix only and cannot replace newer live data',()=>{
  const db=new Store(':memory:')
  db.ingest({ticks:[t(100,2),t(160,0)]})
  const seed={csv:true,ticks:[t(0,1),t(60,0),t(100,7),t(160,0)]}
  assert.equal(db.ingest(seed),2)
  assert.equal(db.ingest(seed),0)
  assert.equal(db.report(start+HOUR).today.gallons,3)
})
test('raw state changes capture only chosen context and bound data loss at sensor removal',()=>{
  const store=new Store(':memory:')
  const id='zone.home'
  const e=(entity_id,state)=>({time_fired:new Date(start+MIN).toISOString(),
    data:{entity_id,new_state:state==null?null:{state,last_changed:new Date(start).toISOString()}}})
  assert.equal(change(e(id,'0'),store),undefined)
  store.configure({entities:[id],away:id,awayState:'0'},new Map([[id,{state:'2'}]]),start-1)
  store.ingest(change(e(id,'0'),store))
  store.ingest(change(e(FLOW,'1'),store))
  assert.ok(store.report(start+3*MIN).flags.away)
  store.ingest(change(e(FLOW,null),store))
  const interrupted=store.report(start+5*MIN)
  assert.equal(interrupted.available,false)
  assert.equal(interrupted.last.gallons,1)
  assert.equal(interrupted.last.reason,'gap')
})
test('regeneration cadence is recovered from stored raw cycles when LTS is missing',()=>{
  const db=new Store(':memory:')
  const r=Date.parse('2025-01-01T06:10Z')
  const next=r+6*DAY
  db.ingest({ticks:[tick(r,.35),tick(r+4*MIN,.18),tick(r+105*MIN,5.3),
    tick(r+105*MIN+5000,2),tick(r+110*MIN,0),tick(next,.18)]})
  const report=db.report(next+60*MIN)
  assert.equal(report.regeneration.due,true)
  assert.equal(report.regeneration.expected,true)
  assert.equal(report.active.fixture,'Regeneration')
  assert.deepEqual(report.flags,{})
})
