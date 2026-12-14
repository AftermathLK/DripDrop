import { DatabaseSync } from 'node:sqlite'
import { DAY, HOUR, MIN, midnight, holds, volume, segment, round, sum, FLOW } from './flow.js'
import { assess, predict, regeneration, priorRegeneration } from './intelligence.js'

const json = row => JSON.parse(row.body)
const valid = s => typeof s === 'string' && s.trim().length <= 60 && !/[\u0000-\u001f]/.test(s)
const POST_WINDOW = 90000

export class Store {
  constructor(path, options = {}) {
    this.snapshots = new Map()
    this.statements = new Map()
    this.options = { entity: FLOW, ...options }
    if (!/^sensor\.[a-z0-9_]+$/.test(this.options.entity)) throw Error('Set entity to a Home Assistant sensor ID')
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS ticks(t INTEGER PRIMARY KEY, v REAL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS hours(t INTEGER PRIMARY KEY, mean REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(t INTEGER PRIMARY KEY, end INTEGER, body TEXT);
      CREATE INDEX IF NOT EXISTS session_end ON sessions(end);
      CREATE TABLE IF NOT EXISTS edges(t INTEGER PRIMARY KEY, kind TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes(t INTEGER PRIMARY KEY, label TEXT, mode TEXT, extra TEXT);
      CREATE TABLE IF NOT EXISTS context(id TEXT, t INTEGER, value TEXT, PRIMARY KEY(id,t)) WITHOUT ROWID;
    `)
    if (this.get('source') && this.get('source') !== this.options.entity)
      throw Error('This database belongs to another flow entity')
    // A failed connection to the example sensor must not bind an empty database.
    this.settings = this.get('settings') ?? { entities: [], away: '', awayState: 'not_home' }
    this.hours = this.all('SELECT * FROM hours ORDER BY t')
  }
  query(sql) {
    if (!this.statements.has(sql)) this.statements.set(sql,this.db.prepare(sql))
    return this.statements.get(sql)
  }
  all(sql, ...args) { return this.query(sql).all(...args) }
  one(sql, ...args) { return this.query(sql).get(...args) }
  get(k) { return JSON.parse(this.one('SELECT value FROM meta WHERE k=?', k)?.value ?? 'null') }
  set(k, v) { this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k, JSON.stringify(v)) }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const x = fn()
      this.db.exec('COMMIT')
      return x
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  // Include the preceding hold, including when no changes occurred inside the range.
  range(from, end) {
    return this.all(`SELECT t,v FROM ticks WHERE t >= coalesce(
      (SELECT max(t) FROM ticks WHERE t<=?),?) AND t<=? ORDER BY t`, from, from, end)
  }
  ingest({ ticks = [], hours = [], context = [], through, csv = false }) {
    const result = this.transaction(() => {
      if ((ticks.length || hours.length) && !this.get('source')) this.set('source', this.options.entity)
      let earliest = Infinity, added = 0
      const add = this.db.prepare('INSERT OR IGNORE INTO ticks VALUES(?,?,?)')
      const addHour = this.db.prepare('INSERT OR REPLACE INTO hours VALUES(?,?)')
      const addCtx = this.db.prepare('INSERT OR REPLACE INTO context VALUES(?,?,?)')
      const start = csv && this.one('SELECT min(t) t FROM ticks').t
      for (const x of hours) {
        if (!Number.isSafeInteger(x.t) || !Number.isFinite(x.mean) || x.mean < 0) throw Error('Invalid LTS row')
        addHour.run(x.t,x.mean)
      }
      for (const x of ticks) {
        // CSV is a seed. HA history/live wins over overlapping, millisecond-rounded exports.
        if (csv && start != null && x.t >= start - 1) continue
        if (add.run(x.t, x.v, x.state).changes) {
          earliest = Math.min(x.t, earliest)
          added++
        }
      }
      for (const x of context) addCtx.run(x.id, x.t, String(x.value))
      if (through != null) this.set('through', through)
      if (added) this.rebuild(earliest)
      return added
    })
    if (hours.length) this.hours = this.all('SELECT * FROM hours ORDER BY t')
    if (context.length) {
      this.examples = null
      const first = context.reduce((min,x)=>Math.min(min,x.t),Infinity)
      for (const t of this.snapshots.keys()) if (t + POST_WINDOW >= first) this.snapshots.delete(t)
    }
    return result
  }
  rebuild(changed) {
    // Revisit the preceding stitch window and any session spanning it. Never
    // scan years of flows on every change. Derived rows share the raw transaction.
    const latest = this.one('SELECT * FROM sessions ORDER BY t DESC LIMIT 1')
    const open = latest && json(latest).reason === 'open' ? latest.t : changed
    const t = Math.min(changed, open, this.one('SELECT min(t) t FROM sessions WHERE end>=?', changed-15*MIN).t ?? changed)
    const ticks = this.range(t, Number.MAX_SAFE_INTEGER)
    const edges = new Map(this.all('SELECT * FROM edges WHERE t>=?',t).map(x => [x.t,x.kind]))
    const rows = segment(ticks, ticks.at(-1).t, edges)
    this.db.prepare('DELETE FROM sessions WHERE t>=?').run(t)
    const add = this.db.prepare('INSERT INTO sessions VALUES(?,?,?)')
    for (const x of rows) if (x.t >= t) add.run(x.t,x.end,JSON.stringify(x))
  }
  configure(settings, catalog, now) {
    const { entities, away, awayState } = settings
    if (!Array.isArray(entities) || entities.length > 32 || !valid(awayState) || !awayState.trim()
      || (away && !entities.includes(away)) || entities.some(id => !catalog.has(id))) throw Error('Check the selected entities')
    const next = { entities: [...new Set(entities)], away, awayState: awayState.trim() }
    this.transaction(() => {
      for (const id of this.settings.entities) if (!entities.includes(id))
        this.db.prepare('INSERT OR REPLACE INTO context VALUES(?,?,?)').run(id,now,'unknown')
      this.set('settings', next)
      for (const id of next.entities) if (!this.settings.entities.includes(id))
        this.db.prepare('INSERT OR REPLACE INTO context VALUES(?,?,?)').run(id,now,catalog.get(id).state)
    })
    this.snapshots.clear()
    this.settings = next
    this.examples = null
  }
  stateAt(id,t) {
    return this.one('SELECT t,value FROM context WHERE id=? AND t<=? ORDER BY t DESC LIMIT 1', id,t)
  }
  snapshot(t, now) {
    if (this.snapshots.has(t)) return this.snapshots.get(t)
    const out = {}
    for (const id of this.settings.entities) {
      const start = this.stateAt(id,t)?.value
      if (start == null) continue
      const until = Math.min(now,t+POST_WINDOW)
      const after = this.stateAt(id,until)?.value
      const changed = Boolean(this.one('SELECT 1 FROM context WHERE id=? AND t>? AND t<=? AND value<>? LIMIT 1',id,t,until,start))
      out[id] = { start, after, changed }
      if (start !== '' && after !== '' && Number.isFinite(+start) && Number.isFinite(+after))
        out[id].delta = round(after-start)
    }
    if (t + POST_WINDOW <= now) {
      if (this.snapshots.size >= 2000) this.snapshots.delete(this.snapshots.keys().next().value)
      this.snapshots.set(t,out)
    }
    return out
  }
  edit({ t, action, label = '', mode = 'normal', extra = [], at, next }) {
    const row = this.one('SELECT * FROM sessions WHERE t=?', t)
    if (!row || json(row).reason === 'open') throw Error('Choose a completed session')
    const event = json(row)
    const right = this.one('SELECT * FROM sessions WHERE t>? ORDER BY t LIMIT 1',t)
    const edge = this.db.prepare('INSERT OR REPLACE INTO edges VALUES(?,?)')
    const pin = event => {
      edge.run(event.t, 'split')
      for (const [start] of event.bursts.slice(1)) edge.run(start,'join')
    }
    this.transaction(() => {
      if (action === 'label') {
        if (!['normal','ignore','maintenance'].includes(mode) || !valid(label) ||
          !Array.isArray(extra) || extra.length > event.overlaps.length || !extra.every(valid)) throw Error('Invalid label')
        this.db.prepare('INSERT OR REPLACE INTO notes VALUES(?,?,?,?)').run(t,label.trim(),mode,JSON.stringify(extra.map(s=>s.trim())))
        pin(event)
        if (right) edge.run(right.t,'split')
      } else if (action === 'merge') {
        if (!right || right.t !== next || json(right).reason === 'open' ||
          this.one('SELECT 1 FROM ticks WHERE t>=? AND t<=? AND v IS NULL LIMIT 1',t,next))
          throw Error('Cannot merge across a gap or a changed session')
        pin(event)
        pin(json(right))
        edge.run(next,'join')
        this.db.prepare('DELETE FROM notes WHERE t IN (?,?)').run(t,next)
        this.rebuild(t)
      } else if (action === 'split') {
        if (!Number.isSafeInteger(at) || at <= t || at >= event.end) throw Error('Split inside the waveform')
        pin(event)
        const following = event.bursts.find(([s]) => s >= at)
        const cut = event.bursts.some(([s,e]) => at >= s && at < e) ? at : following?.[0]
        if (!cut) throw Error('No following pulse')
        edge.run(cut,'split')
        this.db.prepare('DELETE FROM notes WHERE t=?').run(t)
        this.rebuild(t)
      } else throw Error('Unknown edit')
    })
    this.examples = null
  }
  training(now) {
    if (this.examples && now < this.expires) return this.examples
    const rows = this.all(`SELECT * FROM (SELECT s.body,n.label,row_number() OVER
      (PARTITION BY n.label ORDER BY n.t DESC) AS rank FROM notes n JOIN sessions s ON s.t=n.t
      WHERE n.mode='normal' AND n.label!='') WHERE rank<=20`)
    this.expires = now + MIN
    this.examples = rows.map(row => {
      const x = json(row)
      return { label: row.label, features: x.features, context: this.snapshot(x.t,now) }
    })
    return this.examples
  }
  previousCycle(t) {
    const long = this.all('SELECT body FROM sessions WHERE t BETWEEN ? AND ? AND end-t>=? ORDER BY t DESC',
      t-10*DAY,t-DAY,95*MIN)
    for (const row of long) {
      const x = json(row)
      if (x.peak < 4.3 || x.bursts.length > 1) continue
      const info = regeneration({ ...x,parts:holds(this.range(x.t,x.end),x.end) })
      if (info?.phase === 'backwash') return x.t
    }
    return priorRegeneration(this.hours,t)
  }
  describe(row, now, detail = false) {
    let x = json(row)
    let data
    if (x.reason === 'open' || detail || (x.seconds > 3600 && new Date(x.t).getHours() <= 3)) {
      data = this.range(x.t, x.reason === 'open' ? now : x.end)
      if (x.reason === 'open') {
        const edges = new Map(this.all('SELECT * FROM edges WHERE t>=?',x.t).map(e=>[e.t,e.kind]))
        x = segment(data,now,edges).find(s=>s.t===x.t) ?? x
      }
    }
    const note = this.one('SELECT * FROM notes WHERE t=?',x.t)
    const context = this.snapshot(x.t,now)
    let result = predict({ ...x, context }, this.training(now))
    // A third short fill can begin and end between state changes. For live
    // inference only, include matching closed fills without moving their gallons.
    if (x.reason === 'open' && x.bursts.length === 1 && x.seconds <= 26 && this.training(now).length) {
      const rows = this.range(x.t-15*MIN,now)
      const edges = new Map(this.all('SELECT * FROM edges WHERE t>=?',x.t-15*MIN).map(e=>[e.t,e.kind]))
      const live = segment(rows,now,edges).at(-1)
      if (live?.bursts.length >= 3 && live.reason === 'open') {
        const candidate = predict({...live,context:this.snapshot(live.t,now)},this.training(now))
        if (candidate.confidence > result.confidence) result = candidate
      }
    }
    if (x.seconds >= 60 && data && new Date(x.t).getHours() <= 3) {
      const info = regeneration({ ...x, parts: holds(data,x.end) }, this.previousCycle(x.t))
      if (info?.expected) result = { fixture: 'Regeneration', confidence: info.phase === 'backwash' ? 98 : 70 }
    }
    const mode = note?.mode ?? 'normal'
    if (note?.label) result = { fixture: note.label, confidence: 100 }
    if (mode !== 'normal') result = { fixture: mode === 'maintenance' ? 'Maintenance' : 'Ignored', confidence: 100 }
    const extra = JSON.parse(note?.extra ?? '[]')
    const event = { ...x, ...result, mode, label: note?.label ?? '', extra }
    if (detail) {
      const following = this.one('SELECT * FROM sessions WHERE t>? ORDER BY t LIMIT 1',x.t)
      event.next = following && json(following).reason !== 'open'
        && !this.one('SELECT 1 FROM ticks WHERE t>=? AND t<=? AND v IS NULL LIMIT 1',x.t,following.t)
        ? following.t : null
      event.context = context
      event.wave = holds(data,x.end).map(p=>[Math.max(x.t,p.t),p.v])
    }
    return event
  }
  list(before, now, limit = 35) {
    return this.all('SELECT * FROM sessions WHERE t<? ORDER BY t DESC LIMIT ?',before,limit)
      .map(r=>this.describe(r,now))
  }
  detail(t,now) {
    const row = this.one('SELECT * FROM sessions WHERE t=?',t)
    if (!row) throw Error('Session changed. Refresh and select it again.')
    return this.describe(row,now,true)
  }
  report(now) {
    const today = midnight(now), week = midnight(now,true)
    const totals = [new Map(), new Map()]
    const rows = this.all('SELECT * FROM sessions WHERE end>=? OR t=(SELECT max(t) FROM sessions) ORDER BY t DESC',week)
    let active = null, last = null
    for (const row of rows) {
      const x = this.describe(row,now)
      if (x.reason === 'open') active = x
      else last ??= x
      for (const [i,start] of [today,week].entries()) {
        if (x.end <= start) continue
        const add = (name,g) => totals[i].set(name,(totals[i].get(name) ?? 0)+g)
        const parts = start > x.t ? holds(this.range(start,x.end),x.end) : null
        let gallons = parts ? volume(parts,start) : x.gallons
        if (x.mode === 'normal') x.overlaps.forEach((o,j) => {
          if (o.end <= start) return
          const extra = o.t >= start ? o.gallons : volume(parts,start,o.end)-o.base*(o.end-start)/MIN
          add(x.extra[j] || 'Possible overlap',extra)
          gallons -= extra
        })
        add(x.fixture, gallons)
      }
    }
    if (!last) last = this.list(active?.t ?? now+1,now,1)[0] ?? null
    const periods = totals.map(m=>({ gallons: round(sum([...m.values()],x=>x)),
      fixtures: Object.fromEntries([...m].map(([k,v])=>[k,round(v)])) }))
    const away = this.settings.away && this.stateAt(this.settings.away,now)
    let from = now - DAY
    if (active) from = Math.min(from,active.t)
    const alert = assess(this.range(from,now),this.hours,now,{ ...this.options,
      prior: active ? this.previousCycle(active.t) : undefined,
      away: !!away && away.value === this.settings.awayState, awaySince: away?.t })
    return { now, active, last, today: periods[0], week: periods[1], ...alert }
  }
}
