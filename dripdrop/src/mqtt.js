import mqtt from 'mqtt'
import { RULES } from './intelligence.js'
import { round } from './flow.js'
import { supervisor } from './ha.js'

const prefix = 'dripdrop'
const availability = prefix + '/availability'
const device = { identifiers:['dripdrop_local'], name:'DripDrop', manufacturer:'DripDrop', model:'Water intelligence' }

export function discovery() {
  const configs = {}
  function add(key,name,opts={},attrs=false,binary=false) {
    const type = binary ? 'binary_sensor' : 'sensor'
    const id = prefix + '_' + key
    const state_topic = prefix + '/' + key
    configs['homeassistant/'+type+'/'+id+'/config'] = {
      name,unique_id:id,default_entity_id:type+'.'+id,device,state_topic,availability_topic:availability,
      ...(attrs ? {json_attributes_topic:state_topic+'/details'} : {}), ...opts
    }
  }
  add('active_fixture','Active fixture',{icon:'mdi:faucet'},true)
  add('confidence','Confidence',{unit_of_measurement:'%'})
  add('last_session','Last session',{icon:'mdi:water-check'},true)
  for (const key of ['today','week']) add(key,key === 'today' ? 'Today' : 'This week',
    {device_class:'water',unit_of_measurement:'gal'},true)
  add('alert','Water alert',{device_class:'problem'},true,true)
  for (const [key,name] of Object.entries(RULES)) add(key,name,{device_class:'problem'},true,true)
  add('regeneration','Regeneration',{icon:'mdi:water-sync'},true,true)
  return configs
}
function summary(x) {
  return x ? { start:new Date(x.t).toISOString(), end:x.reason==='open'?null:new Date(x.end).toISOString(),
    seconds:Math.round(x.seconds),gallons:round(x.gallons),peak_gpm:round(x.peak),confidence:x.confidence,
    fixture:x.fixture,kind:x.kind,pulses:x.bursts.length,overlaps:x.overlaps.length,
    interrupted:x.reason==='gap' } : {}
}
export function messages(report) {
  const {active,last,today,week,flags,regeneration} = report
  const result = {}
  const put = (key,value,attributes) => {
    const topic = prefix+'/'+key
    if (attributes) result[topic+'/details'] = JSON.stringify(attributes)
    result[topic] = String(value)
  }
  put('active_fixture',active?.fixture ?? 'Idle',summary(active))
  put('confidence',active?.confidence ?? 0)
  put('last_session',last?.fixture ?? 'None',summary(last))
  put('today',today.gallons,{ fixtures:today.fixtures })
  put('week',week.gallons,{ fixtures:week.fixtures })
  put('alert',Object.keys(flags).length?'ON':'OFF',{ reasons:Object.keys(flags), details:flags })
  for (const key of Object.keys(RULES)) put(key,flags[key]?'ON':'OFF',flags[key] ?? {})
  put('regeneration',regeneration?.expected?'ON':'OFF',regeneration ?? {})
  return result
}

export function broker(runtime, update, get = supervisor) {
  let client, retry, stopped = false
  const cache = new Map()
  function send(topic,value) {
    if (client?.connected && cache.get(topic)!==value) {
      client.publish(topic,value,{qos:1,retain:true})
      cache.set(topic,value)
    }
  }
  async function start() {
    try {
      const {data} = await get('services/mqtt')
      if (stopped) return
      const {host,port,username,password,ssl} = data
      client = mqtt.connect({protocol:ssl?'mqtts':'mqtt',host,port,username,password,
        clientId:'dripdrop_app',reconnectPeriod:0,connectTimeout:15000,
        will:{topic:availability,payload:'offline',qos:1,retain:true}})
      const announce = () => {
        cache.clear()
        for (const [topic,config] of Object.entries(discovery())) send(topic,JSON.stringify(config))
        update()
      }
      client.on('connect',()=>{
        runtime.mqtt = true
        client.subscribe('homeassistant/status')
        announce()
      })
      client.on('message',(_,payload)=>{ if (payload.toString()==='online') announce() })
      client.on('error',()=>console.warn('MQTT connection error'))
      client.on('close',()=>{
        runtime.mqtt = false
        if (!stopped) retry = setTimeout(start,10000)
      })
    } catch {
      console.warn('Waiting for Supervisor MQTT service')
      if (!stopped) retry = setTimeout(start,15000)
    }
  }
  void start()
  return {
    push(report) {
      if (runtime.online && report.available) {
        for (const [topic,value] of Object.entries(messages(report))) send(topic,value)
        send(availability,'online')
      } else send(availability,'offline')
    },
    close() {
      stopped = true
      clearTimeout(retry)
      send(availability,'offline')
      client?.end()
    }
  }
}
