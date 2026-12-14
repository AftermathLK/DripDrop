import { DAY, HOUR, tick } from './flow.js'

const iso = t => new Date(t).toISOString()
export async function supervisor(path) {
  const response = await fetch('http://supervisor/' + path, {
    headers: { Authorization: 'Bearer ' + process.env.SUPERVISOR_TOKEN },
    signal: AbortSignal.timeout(45000)
  })
  if (!response.ok) throw Error('Supervisor request failed: HTTP ' + response.status)
  return response.json()
}

// One authenticated connection. Subscribe before requesting history so that
// state changes during backfill can be replayed through the same primary keys.
export class Socket {
  constructor(token, onEvent, onClose, url = 'ws://supervisor/core/websocket') {
    this.ws = new WebSocket(url)
    this.requests = new Map()
    this.seq = 0
    this.ready = new Promise((resolve,reject) => {
      const timeout = setTimeout(()=>this.ws.close(), 30000)
      this.ws.onmessage = ({data}) => {
        const msg = JSON.parse(data)
        if (msg.type === 'auth_required') this.ws.send(JSON.stringify({ type:'auth',access_token:token }))
        else if (msg.type === 'auth_ok') { clearTimeout(timeout); resolve() }
        else if (msg.type === 'auth_invalid') this.ws.close()
        else if (msg.type === 'event') onEvent(msg.event)
        else if (this.requests.has(msg.id)) {
          const { ok, fail, timer } = this.requests.get(msg.id)
          this.requests.delete(msg.id)
          clearTimeout(timer)
          if (msg.success || msg.type === 'pong') ok(msg.result)
          else fail(Error('HA command failed: ' + msg.error?.code))
        }
      }
      this.ws.onerror = () => this.ws.close()
      this.ws.onclose = () => {
        clearTimeout(timeout)
        reject(Error('HA authentication interrupted'))
        for (const {fail,timer} of this.requests.values()) {
          clearTimeout(timer)
          fail(Error('HA disconnected'))
        }
        this.requests.clear()
        onClose()
      }
    })
  }
  call(type, data={}) {
    if (this.ws.readyState !== 1) return Promise.reject(Error('HA offline'))
    const id = ++this.seq
    return new Promise((ok,fail) => {
      const timer = setTimeout(()=>{
        this.requests.delete(id)
        fail(Error('HA timeout: ' + type))
      },45000)
      this.requests.set(id,{ok,fail,timer})
      this.ws.send(JSON.stringify({ id,type,...data }))
    })
  }
}

export function decodeHistory(data, entity, from, end) {
  const rows = data.flat().filter(x => x.entity_id === entity)
  return rows.map(x => tick(Date.parse(x.last_changed),x.state))
    .filter(x => x.t >= from && x.t <= end)
}

export async function backfill(store, until, get = supervisor) {
  const { entity, history_days = 10 } = store.options
  const through = store.get('through')
  const lower = until - history_days*DAY
  const from = Math.max(lower, (through ?? lower) - 10000)
  const params = new URLSearchParams({ filter_entity_id:entity, end_time:iso(until), no_attributes:'true', significant_changes_only:'0' })
  const data = await get('core/api/history/period/' + iso(from) + '?' + params)
  const ticks = decodeHistory(data,entity,from,until)
  const current = await get('core/api/states/' + entity)
  if (!['gal/min','gpm'].includes(current.attributes?.unit_of_measurement?.toLowerCase())
      && !['unknown','unavailable'].includes(current.state)) throw Error('Expected flow in gal/min')
  const t = Math.max(from, Date.parse(current.last_changed))
  if (!ticks.length || t > ticks.at(-1).t) ticks.push(tick(t,current.state))
  if (through && (through < lower || (!data.flat().length && t > through))) {
    // Retention has elapsed or no history is available to bridge this outage.
    ticks.unshift(tick(through+1,'history_gap'))
  }
  return ticks
}

export async function syncHours(store, socket, now) {
  const end = Math.floor(now/HOUR)*HOUR, id = store.options.entity
  let from = store.get('ltsThrough') ?? end - 730*DAY
  if (from >= end) return
  // Revisit the last two hours: statistics can be written late.
  from -= 2*HOUR
  while (from < end) {
    const stop = Math.min(end, from+60*DAY)
    const byId = await socket.call('recorder/statistics_during_period',{
      statistic_ids:[id],start_time:iso(from),end_time:iso(stop),period:'hour',types:['mean']
    })
    const hours = (byId[id] ?? []).filter(x=>x.mean != null && x.start < end)
      .map(x=>({t: typeof x.start === 'number' ? x.start : Date.parse(x.start), mean:x.mean}))
    store.ingest({ hours })
    store.set('ltsThrough',stop)
    from = stop
  }
}

export function change(event, store) {
  const {entity_id:id,new_state:state,old_state:old} = event.data
  if (id !== store.options.entity && !store.settings.entities.includes(id)) return
  if (state && state.state === old?.state && state.last_changed === old.last_changed) return
  const t = Date.parse(state?.last_changed ?? event.time_fired)
  const value = state?.state ?? 'unavailable'
  if (id === store.options.entity) {
    const unit = state?.attributes?.unit_of_measurement
    return {ticks:[tick(t, unit && !['gal/min','gpm'].includes(unit.toLowerCase()) ? 'unit_changed' : value)]}
  }
  if (store.settings.entities.includes(id)) return {context:[{id,t,value}]}
}

// On an interrupted connection, stop extending the last hold at the last
// confirmed horizon. Recovery replays the outage from Recorder first.
export function connectHA(store, runtime, update) {
  let connection, retry, stopped = false, delay = 2000
  async function connect() {
    const queue = []
    let streaming = false, lost = false, busy = false, timer
    const socket = connection = new Socket(process.env.SUPERVISOR_TOKEN, event=>{
      const batch = change(event,store)
      if (!batch) return
      if (!streaming) queue.push(batch)
      else {
        store.ingest({ ...batch,through:Date.now() })
        if (batch.ticks || batch.context?.[0]?.id === store.settings.away) update()
      }
    },()=>{
      lost = true
      clearInterval(timer)
      runtime.online = false
      runtime.catalog = null
      update()
      if (!stopped) {
        retry = setTimeout(connect,delay)
        delay = Math.min(60000,delay*2)
      }
    })
    function fail(error) {
      console.warn(error.message)
      if (!lost) socket.ws.close()
    }
    async function refreshHours() {
      if (busy) return
      busy = true
      try {
        await syncHours(store,socket,Date.now())
        runtime.ltsError = false
      } catch (error) {
        console.warn('Statistics will retry:',error.message)
        runtime.ltsError = true
      } finally { busy = false }
    }
    try {
      await socket.ready
      await socket.call('subscribe_events',{event_type:'state_changed'})
      const config = await socket.call('get_config')
      if (lost) return
      process.env.TZ = config.time_zone
      runtime.zone = config.time_zone
      const until = Date.now()
      const ticks = await backfill(store,until)
      const context = []
      const previous = store.get('through')
      const watched = store.settings.entities
      // Fetch the selected states together so HA never receives a burst of
      // individual REST requests on a house with many context entities.
      const states = watched.length ? await socket.call('get_states') : []
      const snapshotAt = Date.now()
      for (const id of watched) {
        if (previous && previous < until) context.push({ id,t:previous+1,value:'unknown' })
        const state = states.find(s=>s.entity_id===id)
        context.push({ id,t:snapshotAt,value:state?.state ?? 'unavailable' })
      }
      if (lost) return
      for (const batch of queue) {
        if (batch.ticks) ticks.push(...batch.ticks)
        if (batch.context) context.push(...batch.context)
      }
      queue.length = 0
      store.ingest({ticks,context,through:until})
      streaming = true
      runtime.online = true
      runtime.catalog = async () => {
        const states = await socket.call('get_states')
        return new Map(states.map(x=>[x.entity_id,{ name:x.attributes.friendly_name ?? x.entity_id,state:x.state }]))
      }
      delay = 2000
      update()
      let pending = false
      timer = setInterval(async()=>{
        if (pending) return
        pending = true
        try {
          await socket.call('ping')
          if (lost) return
          store.set('through',Date.now())
          if ((store.get('ltsThrough') ?? 0) < Math.floor(Date.now()/HOUR)*HOUR) void refreshHours()
        } catch (error) { fail(error) } finally { pending = false }
      },30000)
      void refreshHours()
    } catch (error) { fail(error) }
  }
  void connect()
  return () => { stopped = true; clearTimeout(retry); connection?.ws.close() }
}
