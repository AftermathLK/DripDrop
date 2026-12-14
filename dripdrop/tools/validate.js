import { readFileSync } from 'node:fs'
import { readCSV, DAY, MIN, pulses, round, sum, segment } from '../src/flow.js'
import { assess } from '../src/intelligence.js'
import { Store } from '../src/store.js'

// Inherits the local time zone unless TZ is set explicitly.
const data=readCSV(readFileSync(process.argv[2],'utf8'),process.argv[3])
const db=new Store(':memory:')
db.ingest(data)
const end=data.ticks.at(-1).t
const sessions=segment(data.ticks,end)
const starts=[]
let prev={}
for (let t=data.ticks[0].t;t<=end;t+=MIN) {
  const {flags}=assess(db.range(t-DAY,t),data.hours,t)
  for (const [rule,details] of Object.entries(flags)) if (!prev[rule])
    starts.push({time:new Date(t).toISOString(),rule,details})
  prev=flags
}
console.log(JSON.stringify({ hourly:data.hours.length, raw:data.ticks.length,
  pulses:pulses(data.ticks,end).length, sessions:sessions.length,
  cycles:sessions.filter(x=>x.kind==='cycle').length, overlaps:sum(sessions,x=>x.overlaps.length),
  gallons:round(sum(sessions,x=>x.gallons)), alertsAtOneMinuteResolution:starts }, null,2))
