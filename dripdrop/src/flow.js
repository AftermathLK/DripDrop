export const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR
export const FLOW = 'sensor.water_flow_rate'
export const round = x => Math.round(x * 1000) / 1000
export const sum = (a, f) => a.reduce((s, x) => s + f(x), 0)
export const quantile = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)] ?? 0

// Process TZ is the HA installation's IANA zone, set before ingestion.
export function midnight(t, week = false) {
  const d = new Date(t)
  if (week) d.setDate(d.getDate() - (d.getDay() + 6) % 7)
  return d.setHours(0, 0, 0, 0)
}
export function tick(t, state) {
  const n = +state
  const v = state != null && String(state).trim() && Number.isFinite(n) && n >= 0 ? n : null
  if (!Number.isSafeInteger(t) || t < 0) throw Error('Invalid timestamp')
  return { t, v, state: String(state) }
}

export function readCSV(text, entity = FLOW) {
  const [header, ...lines] = text.trim().replaceAll('"', '').split(/\r?\n/)
  if (header !== 'entity_id,state,last_changed') throw Error('Expected HA history.csv columns')
  const ticks = [], hours = []
  let last = -1
  for (const line of lines) {
    const [id, state, stamp] = line.split(',')
    if (id !== entity) continue
    const row = tick(Date.parse(stamp), state)
    if (row.t <= last) throw Error('CSV must be in increasing time order')
    last = row.t
    // This export has a leading block of exact-UTC-hour LTS rows.
    if (!ticks.length && row.t % HOUR === 0) {
      if (row.v != null) hours.push({ t: row.t, mean: row.v })
    } else ticks.push(row)
  }
  if (!hours.length && !ticks.length) throw Error('No matching flow data')
  return { hours, ticks }
}

// Each interval is [t,end). A change closes the previous hold even at a gap.
// Do not project the last value past an explicitly observed watermark.
export function holds(ticks, until) {
  const out = []
  for (let i = 0; i < ticks.length; i++) {
    const { t, v } = ticks[i]
    if (t >= until) break
    out.push({ t, v, end: Math.min(ticks[i + 1]?.t ?? until, until) })
  }
  return out
}
export function volume(parts, start = -Infinity, end = Infinity) {
  return sum(parts, x => (x.v ?? 0) * Math.max(0, Math.min(x.end, end) - Math.max(x.t, start)) / MIN)
}

function pulse(parts, end, reason, epoch) {
  return { t: parts[0].t, end, reason, epoch, parts, seconds: (end - parts[0].t) / 1000,
    peak: parts.reduce((m, x) => Math.max(m, x.v), 0), gallons: volume(parts) }
}

export function pulses(ticks, until, edges = new Map()) {
  const out = [], cuts = [...edges].filter(([, k]) => k === 'split').map(([t]) => t).sort((a,b) => a-b)
  let parts = [], epoch = 0, ci = 0
  function close(t, reason) {
    if (parts.length) out.push(pulse(parts, t, reason, epoch))
    parts = []
  }
  for (let i = 0; i < ticks.length; i++) {
    const { t, v } = ticks[i]
    if (t > until) break
    if (!(v > 0)) {
      close(t, v === null ? 'gap' : 'zero')
      if (v === null) epoch++
      continue
    }
    const end = Math.min(until, ticks[i + 1]?.t ?? until)
    let from = t
    while (ci < cuts.length && cuts[ci] < end) {
      const cut = cuts[ci++]
      if (cut < t) continue
      if (cut > from) parts.push({ t: from, end: cut, v })
      close(cut, 'split')
      from = cut
    }
    parts.push({ t: from, v, end })
  }
  close(until, 'open')
  return out
}

// Sustained elevated plateaus bounded by a return to the same underlying
// level. Estimate the base with a duration-weighted median, never by tick count.
function residuals(p) {
  if (p.seconds < 100 || p.parts.length < 3) return []
  const sorted = p.parts.slice().sort((a,b) => a.v-b.v)
  let remaining = (p.end - p.t) / 2
  const base = sorted.find(x => (remaining -= x.end - x.t) <= 0).v
  if (base < 0.4) return []
  const out = [], threshold = base + Math.max(0.65, 0.33 * base)
  let run = []
  for (const part of p.parts) {
    if (part.v >= threshold) run.push(part)
    else if (run.length) {
      const t = run[0].t, end = part.t
      if (end-t >= 9000 && end-t <= 150000 && t-p.t >= 10000 && p.end-end >= 10000) {
        const extra = run.map(x => ({ ...x, v: x.v - base }))
        out.push({ t, end, base, gallons: volume(extra), peak: Math.max(...extra.map(x => x.v)) })
      }
      run = []
    }
  }
  return out
}

function related(a, b, anchor) {
  const dt = (b.t - a.t) / 1000, gap = (b.t - a.end) / 1000
  const near = (x, y, tolerance) => Math.abs(x-y) <= Math.max(x,y) * tolerance
  if (Math.min(a.peak,b.peak) < 0.44 || !near(anchor.peak, b.peak, 0.23)) return false
  if ([a,b,anchor].every(x => x.seconds >= 3 && x.seconds <= 26))
    return dt >= 35 && dt <= 150 && gap >= 14
  return [a,b,anchor].every(x => x.seconds >= 27 && x.seconds <= 115)
    && gap >= 120 && gap <= 720 && near(anchor.seconds,b.seconds,0.32)
}

function session(group, manual) {
  const first = group[0], last = group.at(-1)
  const overlaps = group.flatMap(residuals)
  const gallons = sum(group, x => x.gallons)
  const wet = sum(group, x => x.seconds)
  const peak = Math.max(...group.map(x => x.peak))
  const seconds = (last.end - first.t) / 1000
  return { t: first.t, end: last.end, seconds, wet, peak, gallons, reason: last.reason,
    kind: manual ? 'merged' : group.length > 1 ? 'cycle' : overlaps.length ? 'overlap' : 'draw',
    overlaps, bursts: group.map(({ t, end }) => [t, end]),
    features: [seconds, wet, gallons - sum(overlaps, x => x.gallons),
      overlaps.length ? overlaps[0].base : peak, group.length, wet / (seconds || 1)] }
}

export function segment(ticks, until, edges = new Map()) {
  const ps = pulses(ticks, until, edges), groups = []
  for (let i = 0; i < ps.length;) {
    let j = i + 1
    while (j < ps.length && ps[i].epoch === ps[j].epoch && !edges.has(ps[j].t)
      && ps[j].t - ps[i].t < 2 * HOUR && related(ps[j-1], ps[j], ps[i])) j++
    if (j - i < 3) j = i + 1
    const group = ps.slice(i, j), prev = groups.at(-1)
    if (prev && edges.get(ps[i].t) === 'join' && ps[i].epoch === prev.ps.at(-1).epoch) {
      prev.ps.push(...group)
      prev.manual = true
    } else groups.push({ ps: group, manual: false })
    i = j
  }
  return groups.map(g => session(g.ps, g.manual))
}
