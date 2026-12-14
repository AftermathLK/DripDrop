import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tick, segment, pulses, HOUR, MIN, DAY, midnight } from '../src/flow.js'
import { assess, baseline, predict } from '../src/intelligence.js'
import { Store } from '../src/store.js'
process.env.TZ='America/Toronto'
const t=Date.parse('2025-01-15T15:00Z')
const stream = (...rows)=>rows.map(([sec,v])=>tick(t+sec*1000,v))

test('ZOH stops at unknown and unavailable, preserves sensor floor and no artificial timeouts',()=>{
  const x=stream([0,1],[60,2],[90,'unknown'],[3600,.0264],[7200,'unavailable'],[7201,.0264],[7301,0])
  const events=segment(x,t+DAY)
  assert.equal(events.length,3)
  assert.equal(events[0].gallons,2)
  assert.equal(events[1].reason,'gap')
  assert.ok(Math.abs(events[1].gallons-1.584)<.00001)
  assert.equal(tick(t,-1).v,null)
  assert.equal(tick(t,'').v,null)
})
test('three long similar fills can form a cycle and a gap blocks stitching',()=>{
  const x=stream([0,2],[40,0],[360,2.1],[405,0],[750,2],[790,0])
  assert.equal(segment(x,t+HOUR)[0].kind,'cycle')
  x.splice(2,0,tick(t+MIN,'unknown'))
  assert.equal(segment(x,t+HOUR).length,3)
})
test('high, continuous and away rely on elapsed time during a held state',()=>{
  const x=stream([0,6])
  assert.deepEqual(assess(x,[],t+29000,{away:true}).flags,{})
  const r=assess(x,[],t+HOUR,{away:true})
  assert.ok(r.flags.high && r.flags.continuous && r.flags.away)
  assert.ok(!assess(x,[],t+HOUR,{away:true,awaySince:t+HOUR-1000}).flags.away)
  assert.equal(assess(stream([0,6],[10,'unknown']),[],t+HOUR).available,false)
})
test('micro refill cadence and no quiet window require evidence',()=>{
  const x=stream([0,.5],[10,0],[600,.5],[610,0],[1200,.5],[1210,0],[1800,.5],[1810,0])
  assert.equal(assess(x,[],t+31*MIN).flags.refills.count,4)
  assert.equal(assess(x,[],t+2*HOUR).flags.refills,undefined)
  assert.ok(assess(stream([0,.03]),[],t+DAY).flags.no_zero)
  for (const v of [0,'unavailable']) {
    assert.ok(!assess(stream([0,.03],[600,v],[900,.03]),[],t+DAY).flags.no_zero)
  }
  assert.ok(!assess(stream([0,.03]),[],t+DAY-1).flags.no_zero)
})
test('seasonal baseline uses only past local matching hours',()=>{
  const h=Array.from({length:30},(_,i)=>({t:t-(i+1)*DAY,mean:.04}))
  h.push({t:t+DAY,mean:400})
  const b=baseline(h,t)
  assert.equal(b.seasonal,true)
  assert.equal(b.median,2.4)
  assert.equal(b.hours,30)
  assert.ok(assess(stream([0,2]),h,t+16*MIN).flags.unusual)
  assert.ok(!assess(stream([0,.1]),h,t+10*MIN).flags.unusual)
})
test('time clipping at local midnight and Monday across DST',()=>{
  const start = Date.parse('2024-03-11T03:59:00Z')
  const db=new Store(':memory:')
  db.ingest({ticks:[tick(start,2),tick(start+2*MIN,0)]})
  const {today,week,last}=db.report(start+3*MIN)
  assert.equal(today.gallons,2)
  assert.equal(week.gallons,2)
  assert.equal(last.gallons,4)
  assert.equal(midnight(start),Date.parse('2024-03-10T05:00:00Z'))
})
test('SQLite restart retains labels, split holds, manual joins and raw ticks',()=>{
  const dir=mkdtempSync(join(tmpdir(),'dripdrop-'))
  const path=join(dir,'events.sqlite')
  const db=new Store(path)
  const ticks=stream([0,2],[60,0],[90,1],[150,0],[170,'unknown'],[190,1],[210,0])
  db.ingest({ticks})
  db.edit({action:'split',t,at:t+30000})
  assert.equal(db.detail(t,t+HOUR).gallons,1)
  db.edit({action:'merge',t:t+30000,next:t+90000})
  assert.throws(()=>db.edit({action:'merge',t:t+30000,next:t+190000}),/gap/)
  db.edit({action:'label',t:t+30000,label:'Kitchen'})
  db.db.close()
  const again=new Store(path)
  assert.equal(again.ingest({ticks}),0)
  again.ingest({ticks:stream([500,1],[560,0])})
  const event=again.detail(t+30000,t+HOUR)
  assert.equal(event.fixture,'Kitchen')
  assert.equal(event.gallons,2)
  assert.equal(event.wave[0][0],t+30000)
  assert.equal(again.one('SELECT count(*) n FROM ticks').n,9)
  again.db.close()
  rmSync(join(dir,'events.sqlite'))
  rmdirSync(dir)
})
test('split and rejoin an automatic burst train',()=>{
  const db=new Store(':memory:')
  db.ingest({ticks:stream([0,2],[10,0],[60,2],[70,0],[120,2],[130,0])})
  db.edit({action:'split',t,at:t+30000})
  assert.equal(db.list(t+DAY,t+DAY).length,2)
  db.edit({action:'merge',t,next:t+MIN})
  const x=db.list(t+DAY,t+DAY)
  assert.equal(x.length,1)
  assert.equal(x[0].gallons,1)
})
test('context and post-start deltas disambiguate identical fixtures with one example each',()=>{
  const db=new Store(':memory:')
  const id='sensor.humidity', light='light.bathroom'
  db.configure({entities:[id,light],away:'',awayState:'not_home'},
    new Map([[id,{state:'40'}],[light,{state:'off'}]]),t-1)
  db.ingest({ticks:stream([0,2],[60,0],[900,2],[960,0],[1800,2],[1860,0]),context:[
    {id,t:t+60000,value:50},{id,t:t+120000,value:40},{id,t:t+1860000,value:50},
    {id:light,t:t+15000,value:'on'},{id:light,t:t+30000,value:'off'},
    {id:light,t:t+1815000,value:'on'},{id:light,t:t+1830000,value:'off'}]})
  db.edit({action:'label',t,label:'Shower'})
  db.edit({action:'label',t:t+900000,label:'Laundry'})
  const third=db.detail(t+1800000,t+HOUR)
  assert.equal(third.context[id].delta,10)
  assert.equal(third.context[light].changed,true)
  assert.equal(third.fixture,'Shower')
  assert.ok(third.confidence>60)
  assert.equal(predict({...third,context:{}},db.training(t+HOUR)).fixture,'Unclassified')
  db.edit({action:'label',t,label:'Shower',mode:'maintenance'})
  db.edit({action:'label',t:t+900000,mode:'ignore'})
  assert.equal(db.training(t+HOUR).length,0)
  assert.equal(db.report(t+HOUR).today.gallons,6)
})
test('timer refresh extends a single unchanged flow and closes it exactly once',()=>{
  const db=new Store(':memory:')
  db.ingest({ticks:stream([0,1])})
  const x=db.report(t+HOUR)
  assert.equal(x.active.gallons,60)
  assert.equal(x.today.gallons,60)
  db.ingest({ticks:stream([3600,0])})
  const y=db.report(t+HOUR)
  assert.equal(y.last.gallons,60)
  assert.equal(y.active,null)
  assert.equal(db.list(t+DAY,t+DAY).length,1)
})
