import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { Store } from '../src/store.js'
import { FLOW, MIN, DAY, readCSV, tick, segment, round } from '../src/flow.js'
import { demoNow, seedDemo } from '../src/demo.js'
import { assess, priorRegeneration } from '../src/intelligence.js'
process.env.TZ='UTC'

test('repository metadata and app location agree',()=>{
  const repo=parse(readFileSync(new URL('../../repository.yaml',import.meta.url),'utf8'))
  const app=parse(readFileSync(new URL('../config.yaml',import.meta.url),'utf8'))
  assert.equal(repo.url,app.url)
  assert.equal(app.slug,'dripdrop')
  assert.match(repo.name,/DripDrop/)
})
test('demo waveform shows the base fixture, extra flow, ten fills and captured context',()=>{
  const db=new Store(':memory:')
  seedDemo(db)
  const {today,week,last,flags}=db.report(demoNow)
  assert.ok(week.gallons>today.gallons)
  assert.deepEqual(flags,{})
  assert.equal(last.overlaps.length,1)
  assert.equal(last.extra[0],'Toilet')
  const washer=db.list(demoNow,demoNow)[1]
  assert.equal(washer.bursts.length,10)
  assert.equal(db.detail(washer.t,demoNow).context['sensor.washer_power'].delta,178)
  db.edit({t:washer.t,action:'label',label:''})
  assert.equal(db.detail(washer.t,demoNow).fixture,'Washing machine')
})
test('synthetic HA CSV separates hourly observations, raw holds and gaps',()=>{
  const input=['entity_id,state,last_changed',
    FLOW+',0.02,2025-01-01T01:00:00.000Z',
    FLOW+',0.01,2025-01-01T02:00:00.000Z',
    FLOW+',1.5,2025-01-01T03:00:01.000Z',
    FLOW+',0.5,2025-01-01T03:00:41.000Z',
    FLOW+',unavailable,2025-01-01T03:01:11.000Z',
    FLOW+',0.1,2025-01-01T04:00:00.000Z',
    FLOW+',0,2025-01-01T04:01:00.000Z'].join('\n')
  const {ticks,hours}=readCSV(input)
  assert.equal(hours.length,2)
  const events=segment(ticks,ticks.at(-1).t)
  assert.equal(events.length,2)
  assert.equal(events[0].gallons,1.25)
  assert.equal(events[0].reason,'gap')
  assert.equal(round(events[1].gallons),.1)
})
test('synthetic treatment cycle stays quiet while away and alarms on an overrun',()=>{
  const t=Date.parse('2025-01-18T02:00Z')
  const hours=[.14,.19,.18].map((mean,i)=>({t:t-7*DAY+i*60*MIN,mean}))
  assert.equal(priorRegeneration(hours,t),t-7*DAY)
  const ticks=[tick(t,.4),tick(t+4*MIN,.19),tick(t+75*MIN,.17),tick(t+102*MIN,5.1),
    tick(t+102*MIN+5000,2.1),tick(t+108*MIN,0)]
  for(let now=t;now<=t+108*MIN;now+=5000)
    assert.deepEqual(assess(ticks.filter(x=>x.t<=now),hours,now,{away:true}).flags,{})
  assert.ok(assess(ticks.slice(0,3),hours,t+126*MIN).flags.overrun)
  assert.ok(assess(ticks.slice(0,-1),hours,t+117*MIN).flags.overrun)
  assert.ok(assess([tick(t,2)],hours,t+46*MIN).flags.continuous)
})
