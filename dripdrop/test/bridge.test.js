import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import { readFileSync } from 'node:fs'
import { WebSocketServer } from 'ws'
import packet from 'mqtt-packet'
import { parse } from 'yaml'
import { backfill, Socket, change, syncHours } from '../src/ha.js'
import { broker, discovery, messages } from '../src/mqtt.js'
import { FLOW, DAY, HOUR, tick } from '../src/flow.js'
import { Store } from '../src/store.js'
import { server } from '../src/http.js'
const t=Date.parse('2024-07-17T16:00Z')
const iso=t=>new Date(t).toISOString()
const localhost='127.0.0.1'
test('HA manifest uses Ingress only, with read access via the Core API proxy',()=>{
  const config=parse(readFileSync(new URL('../config.yaml',import.meta.url),'utf8'))
  assert.ok(config.ingress && config.homeassistant_api)
  assert.equal(config.ports,undefined)
  assert.equal(config.options.entity,FLOW)
  assert.ok(config.services.includes('mqtt:want'))
  assert.equal(config.version,JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version)
})
test('Recorder backfill replays idempotently through a disconnect and bounds missing retention',async()=>{
  const db=new Store(':memory:')
  const row=(n,state)=>({entity_id:FLOW,last_changed:iso(t+n),state,attributes:{unit_of_measurement:'gal/min'}})
  const rows=[row(-60000,'1'),row(-50000,'unavailable'),row(-30000,'2'),row(0,'0')]
  const get=async url=>url.includes('history')?[rows]:rows.at(-1)
  const ticks=await backfill(db,t,get)
  db.ingest({ticks,through:t})
  assert.equal(db.list(t+1,t).length,2)
  assert.equal(db.ingest({ticks:await backfill(db,t+1000,get)}),0)
  const recovered=await backfill(db,t+15*DAY,get)
  assert.equal(recovered[0].v,null)
  assert.equal(recovered[0].t,t+1)
  await assert.rejects(backfill(db,t,async url=>url.includes('history')?[]:
    {...rows[0],attributes:{unit_of_measurement:'L/min'}}),/gal\/min/)
})
test('WebSocket authentication, subscription, ping, changes and checkpointed statistics', {timeout:8000},async ctx=>{
  const ws=new WebSocketServer({host:localhost,port:0})
  await once(ws,'listening')
  let statCalls=0
  ws.on('connection',client=>{
    const send=msg=>client.send(JSON.stringify(msg))
    send({type:'auth_required'})
    client.on('message',buf=>{
      const msg=JSON.parse(buf)
      const {type,id}=msg
      if (type==='auth') return send({type:msg.access_token==='demo'?'auth_ok':'auth_invalid'})
      if (type==='ping') return send({type:'pong',id})
      if (type==='subscribe_events') {
        send({id,type:'result',success:true,result:null})
        return send({id,type:'event',event:{data:{entity_id:FLOW,new_state:{state:'1.5',last_changed:iso(t)}}}})
      }
      assert.equal(type,'recorder/statistics_during_period')
      assert.equal(msg.period,'hour')
      statCalls++
      send({type:'result',id,success:true,result:{[FLOW]:[{start:t-HOUR,mean:.11}]}})
    })
  })
  const db=new Store(':memory:')
  const socket=new Socket('demo',event=>db.ingest(change(event,db)),()=>{},'ws://127.0.0.1:'+ws.address().port)
  ctx.after(()=>{socket.ws.close();ws.close()})
  await socket.ready
  await socket.call('subscribe_events',{event_type:'state_changed'})
  await socket.call('ping')
  db.set('ltsThrough',t-DAY)
  await syncHours(db,socket,t)
  await syncHours(db,socket,t)
  assert.equal(statCalls,1)
  assert.equal(db.hours.length,1)
  assert.equal(db.report(t+60000).active.gallons,1.5)
})
test('Ingress filter, POST guard, real HTTP label round trip and no arbitrary requests',async ctx=>{
  const db=new Store(':memory:')
  db.ingest({ticks:[tick(t,1),tick(t+60000,0)]})
  const runtime={report:db.report(t+HOUR)}
  for(const demo of [false,true]){
    const http=server(db,runtime,()=>{runtime.report=db.report(t+HOUR)},demo)
    http.listen(0,localhost)
    await once(http,'listening')
    ctx.after(()=>http.close())
    const url='http://127.0.0.1:'+http.address().port
    const root=await fetch(url+'/')
    assert.equal(root.status,demo?200:403)
    if(!demo)continue
    assert.match(await root.text(),/DripDrop/)
    assert.equal((await fetch(url+'/api/edit',{method:'POST'})).status,404)
    const save=await fetch(url+'/api/edit',{method:'POST',headers:{'X-DripDrop':'1'},body:JSON.stringify({t,action:'label',label:'Sink'})})
    assert.equal(save.status,200)
    assert.equal((await (await fetch(url+'/api/status')).json()).today.fixtures.Sink,1)
    assert.equal((await fetch(url+'/src/ha.js')).status,404)
  }
})
test('MQTT handshake, retained discovery, entity attributes, availability and last will', {timeout:8000},async ctx=>{
  const db=new Store(':memory:')
  db.ingest({ticks:[tick(t,6)]})
  const report=db.report(t+HOUR)
  const seen=new Map()
  const srv=net.createServer()
  srv.listen(0,localhost)
  await once(srv,'listening')
  let resolve, client
  const online=new Promise(ok=>{resolve=ok})
  srv.on('connection',s=>{
    client=s
    const parser=packet.parser()
    s.on('data',data=>parser.parse(data))
    parser.on('packet',p=>{
      const send=msg=>s.write(packet.generate(msg))
      if (p.cmd==='connect') {
        assert.equal(p.will.payload.toString(),'offline')
        send({cmd:'connack',returnCode:0,sessionPresent:false})
      }
      if (p.cmd==='subscribe') send({cmd:'suback',messageId:p.messageId,granted:[0]})
      if (p.cmd==='publish') {
        assert.ok(p.retain)
        seen.set(p.topic,p.payload.toString())
        send({cmd:'puback',messageId:p.messageId})
        if (p.topic==='dripdrop/availability' && p.payload.toString()==='online') resolve()
      }
    })
  })
  const runtime={online:true}
  const mqtt=broker(runtime,()=>mqtt.push(report),async()=>({data:{host:localhost,port:srv.address().port}}))
  ctx.after(async()=>{
    const done=once(client,'close')
    mqtt.close()
    await done
    srv.close()
    assert.equal(seen.get('dripdrop/availability'),'offline')
  })
  await online
  for (const [topic,config] of Object.entries(discovery())) {
    assert.deepEqual(JSON.parse(seen.get(topic)),config)
    assert.ok(seen.has(config.state_topic))
  }
  assert.equal(seen.get('dripdrop/high'),'ON')
  assert.equal(seen.get('dripdrop/alert'),'ON')
  assert.equal(JSON.parse(seen.get('dripdrop/today/details')).fixtures.Unclassified,360)
  assert.equal(messages(report)['dripdrop/active_fixture'],'Unclassified')
})
