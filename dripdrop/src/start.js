import { readFileSync } from 'node:fs'
import { Store } from './store.js'
import { connectHA } from './ha.js'
import { broker } from './mqtt.js'
import { server } from './http.js'
import { readCSV } from './flow.js'

const demo = process.argv[2] === '--demo'
const replay = demo || process.argv[2] === '--replay'
if (!replay && !process.env.SUPERVISOR_TOKEN) throw Error('Run as an HA App or use --replay history.csv')
const options = replay ? (process.argv[4] ? { entity:process.argv[4] } : {}) : JSON.parse(readFileSync('/data/options.json','utf8'))
const store = new Store(replay ? ':memory:' : '/data/dripdrop.sqlite',options)
const runtime = { online:false, mqtt:false, zone:demo?'UTC':Intl.DateTimeFormat().resolvedOptions().timeZone, synthetic:demo, ltsError:false }
let mqtt, stopHA, timer
process.env.TZ = runtime.zone
if (demo) {
  const { seedDemo } = await import('./demo.js')
  runtime.catalog = seedDemo(store)
} else if (replay) {
  const data = readCSV(readFileSync(process.argv[3],'utf8'),store.options.entity)
  if (!data.ticks.length) throw Error('The CSV needs raw flow changes for this sensor ID')
  store.ingest({ ...data, through:data.ticks.at(-1).t })
  runtime.catalog = async()=>new Map([['light.bathroom',{name:'Bathroom',state:'off'}],['zone.home',{name:'Home',state:'1'}]])
}
function refresh() {
  const now = runtime.online ? Date.now() : store.get('through') ?? Date.now()
  runtime.report = store.report(now)
  mqtt?.push(runtime.report)
}
refresh()
if (!replay) {
  mqtt = broker(runtime,refresh)
  stopHA = connectHA(store,runtime,refresh)
  timer = setInterval(refresh,5000)
}
const web = server(store,runtime,refresh,replay)
web.listen(replay ? 8100 : 8099,replay ? '127.0.0.1' : '0.0.0.0',()=>{
  console.log(replay?'Replay at http://127.0.0.1:8100/':'DripDrop listening on Ingress')
})
function shutdown() {
  clearInterval(timer)
  stopHA?.()
  mqtt?.close()
  web.close()
  setTimeout(()=>process.exit(0),2500).unref()
}
process.once('SIGTERM',shutdown)
process.once('SIGINT',shutdown)
