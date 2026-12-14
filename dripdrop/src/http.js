import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { readCSV } from './flow.js'
import { RULES } from './intelligence.js'

const assets = new Map(['index.html','app.js','style.css'].map((file,i)=>[
  i===0?'/':'/'+file,[['text/html','text/javascript','text/css'][i],readFileSync(new URL('../web/'+file,import.meta.url))]
]))
async function body(req,limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Error('File too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString()
}
export function server(store,runtime,refresh,local=false) {
  return createServer(async(req,res)=>{
    const send = (status,data,type='application/json') => {
      res.writeHead(status,{ 'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'" })
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data))
    }
    if (req.socket.remoteAddress !== (local ? '127.0.0.1' : '172.30.32.2')) return send(403,{error:'Ingress only'})
    try {
      const {pathname:path,searchParams:q} = new URL(req.url,'http://localhost')
      const now = runtime.report.now
      if (req.method === 'GET') {
        if (assets.has(path)) {
          const [type,content] = assets.get(path)
          return send(200,content,type)
        }
        if (path === '/health') return send(200,{ok:true})
        if (path === '/api/status') return send(200,{ ...runtime.report, online:runtime.online, mqtt:runtime.mqtt,
          zone:runtime.zone, ltsError:runtime.ltsError, rules:RULES, hours:store.hours.length, demo:local, synthetic:runtime.synthetic,
          examples:[...new Set(store.training(now).map(x=>x.label))], settings:store.settings })
        if (path === '/api/sessions') return send(200,store.list(Number(q.get('before')) || now+1,now))
        if (path === '/api/event') return send(200,store.detail(Number(q.get('t')),now))
        if (path === '/api/entities' && runtime.catalog) {
          const map = await runtime.catalog()
          return send(200,Array.from(map,([id,x])=>[id,x.name]))
        }
      }
      if (req.method === 'POST' && req.headers['x-dripdrop'] === '1') {
        if (path === '/api/import') {
          const csv = readCSV(await body(req,16*1024*1024),store.options.entity)
          if ((csv.ticks.at(-1)?.t ?? 0) > now || csv.ticks.at(-1)?.v > 0)
            throw Error('Use a historical export ending at zero or unavailable')
          const added = store.ingest({...csv,csv:true})
          refresh()
          return send(200,{added,hours:csv.hours.length})
        }
        const data = JSON.parse(await body(req,16384))
        if (path === '/api/edit') store.edit(data)
        else if (path === '/api/settings' && runtime.catalog) store.configure(data,await runtime.catalog(),now)
        else throw Error('Reconnect to Home Assistant first')
        refresh()
        return send(200,{ok:true})
      }
      send(404,{error:'Not found'})
    } catch (e) {
      send(400,{error:e.code?'Unable to process request':e.message})
    }
  })
}
