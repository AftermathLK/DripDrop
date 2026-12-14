import { DAY, HOUR, MIN, holds, pulses, quantile, round, sum, volume } from './flow.js'

const bounded = (v, a, b) => v >= a && v <= b
const duration = (parts, test) => sum(parts, p => test(p) ? p.end - p.t : 0)
const missing = x => x == null || ['unknown', 'unavailable'].includes(x)

// A late-night run is evidence only when the measured phases fit.
// An LTS triplet supplies cadence evidence, never a fabricated session.
export function priorRegeneration(hours, t) {
  for (let i = hours.length - 3; i >= 0; i--) {
    const x = hours[i]
    if (t - x.t > 10 * DAY) break
    if (t - x.t < DAY || !bounded(new Date(x.t).getHours(), 1, 3)) continue
    if (hours[i+2].t === x.t + 2*HOUR && bounded(x.mean, .11, .2)
      && bounded(hours[i+1].mean, .145, .23) && bounded(hours[i+2].mean, .12, .28)) return x.t
  }
}

export function regeneration(p, prior) {
  const age = p.end - p.t
  const hour = new Date(p.t).getHours()
  if (!bounded(hour, 1, 3) || age < MIN) return null
  const phase = p.parts.filter(x => x.t < p.t + 95*MIN)
  const warm = duration(phase, x => x.t < p.t + 4*MIN && bounded(x.v, .30, .50)) >= MIN
  const slow = duration(phase, x => bounded(x.v, .13, .245))
  const earlyHigh = duration(phase, x => x.v > .55)
  const backwash = duration(p.parts, x => x.t >= p.t + 95*MIN && x.v >= 1.5)
  const due = Boolean(prior && bounded((p.t-prior)/DAY, 4.5, 8.5))
  if (earlyHigh > 25000 || (!warm && !due && !backwash && slow < age * .92)) return null
  if (age > 6*MIN && slow < Math.min(age - 5*MIN, 87*MIN) * .89) return null
  if (age <= 6*MIN && !warm && slow < age*.90) return null
  const stuck = age >= 125*MIN || backwash > 9*MIN
  const confirmed = slow >= 75*MIN && backwash >= 15000 && p.peak >= 4.3
  if (p.reason !== 'open' && !stuck && !confirmed) return null
  // A flat low flow without cadence or priming isn't sufficient for a long exemption.
  const expected = !stuck && (confirmed || warm || due || age < 12*MIN)
    && p.peak < 6.0 && !(age < 95*MIN && p.parts.at(-1).v > .55 && age > 6*MIN)
  return { phase: stuck ? 'overrun' : confirmed ? 'backwash' : 'candidate', due, expected, stuck }
}

// The store replaces this immutable array only after an hourly update.
const indexes = new WeakMap()
export function baseline(hours, t, floor = 28) {
  const local = new Date(t)
  let index = indexes.get(hours)
  if (!index || index.zone !== process.env.TZ) {
    index = { zone:process.env.TZ, rows:Array.from({length:24},()=>[]) }
    for (const x of hours) {
      const d = new Date(x.t)
      index.rows[d.getHours()].push({ ...x, month:d.getMonth() })
    }
    indexes.set(hours,index)
  }
  const matches = index.rows[local.getHours()].filter(x => x.t < t && x.t >= t - 730*DAY)
  const seasonal = matches.filter(x => {
    const d = Math.abs(x.month - local.getMonth())
    return Math.min(d, 12-d) <= 1
  })
  const sample = seasonal.length >= 21 ? seasonal : matches
  if (sample.length < 14) return null
  const gallons = sample.map(x => x.mean * 60)
  const median = quantile(gallons, .5), p95 = quantile(gallons, .95)
  return { hours: sample.length, seasonal: sample === seasonal, median: round(median),
    limit: round(Math.max(local.getHours() < 5 ? Math.min(floor,12) : floor, p95 * 1.45, median + 10)) }
}

function repeated(ps, now) {
  const small = ps.filter(p => p.reason === 'zero' && now - p.t <= 3*HOUR &&
    bounded(p.seconds, 3, 55) && bounded(p.gallons, .015, .65))
  for (const last of small.slice(-10).reverse()) {
    const similar = small.filter(p => p.epoch === last.epoch && p.t <= last.t &&
      Math.abs(p.seconds/last.seconds - 1) <= .30 && Math.abs(p.gallons/last.gallons - 1) <= .29 && Math.abs(p.peak/last.peak - 1) <= .25)
    if (similar.length < 4 || now - last.end > 45*MIN) continue
    const times = similar.slice(-4).map(x => x.t)
    const gaps = times.slice(1).map((t,i) => (t-times[i])/MIN)
    if (Math.min(...gaps) >= 3 && Math.max(...gaps) <= 1.55*Math.min(...gaps))
      return { count: 4, interval_minutes: round(quantile(gaps, .5)), gallons: round(last.gallons) }
  }
}

export const RULES = {
  continuous: 'Continuous flow', high: 'High flow', away: 'Flow while away',
  refills: 'Repeated refills', no_zero: 'No quiet window', unusual: 'Unusual hourly usage',
  overrun: 'Regeneration overrun'
}

// Use physical holds for alarms, independently of labels, joins, or manual cuts.
export function assess(ticks, hours, now, options = {}) {
  const intervals = holds(ticks, now)
  const ps = pulses(ticks, now)
  const latest = ticks.at(-1), active = ps.at(-1)?.reason === 'open' ? ps.at(-1) : null
  const flags = {}
  const hour = Math.floor(now/HOUR)*HOUR
  const regenRuns = []
  let regen = null, prior = options.prior
  for (const p of ps) {
    if (p.seconds < 60 || new Date(p.t).getHours() > 3) continue
    const info = regeneration(p, prior && prior < p.t ? prior : priorRegeneration(hours, p.t))
    if (!info) continue
    if (info.expected) regenRuns.push(p)
    if (info.phase === 'backwash') prior = p.t
    if (p === active) regen = info
  }
  if (active) {
    const details = { minutes: round(active.seconds/60), gallons: round(active.gallons), gpm: round(latest.v) }
    if (regen?.stuck) flags.overrun = details
    if (!regen?.expected) {
      if (active.seconds >= (options.continuous_minutes ?? 45)*60) flags.continuous = details
      if (options.away && now - Math.max(active.t, options.awaySince ?? active.t) >= (options.away_minutes ?? 2)*MIN)
        flags.away = details
    }
    let high = 0
    for (let i = active.parts.length-1; i>=0 && active.parts[i].v >= (options.high_gpm ?? 5); i--)
      high += active.parts[i].end - active.parts[i].t
    if (high >= 30000) flags.high = { ...details, sustained_seconds: Math.floor(high/1000) }
  }
  const refill = repeated(ps, now)
  if (refill) flags.refills = refill
  let quiet = 0, longest = 0, covered = 0
  for (const x of intervals) {
    const ms = Math.max(0, x.end - Math.max(x.t, now - DAY))
    if (x.v !== null) covered += ms
    quiet = x.v === 0 ? quiet + ms : 0
    longest = Math.max(longest, quiet)
  }
  if (covered === DAY && longest < 5*MIN) flags.no_zero = { longest_zero_seconds: Math.floor(longest/1000) }
  let currentBaseline
  for (const t of [hour - HOUR, hour]) {
    const b = baseline(hours, t, options.hour_floor_gal)
    if (t === hour) currentBaseline = b
    if (!b) continue
    const total = volume(intervals,t,t+HOUR) - sum(regenRuns, p => volume(p.parts,t,t+HOUR))
    if (total > b.limit) flags.unusual = { ...b, gallons: round(total), hour: new Date(t).toISOString() }
  }
  return { flags, regeneration: regen, baseline: currentBaseline, coverage: round(covered / DAY),
    available: latest?.v != null, gpm: latest?.v ?? null }
}

// A nearest-example classifier with log-scaled physical features. Context can
// separate equal signatures. Missing observations do not count as matches.
function distance(x, y, live) {
  let loss = 0, weight = 0
  const weights = [.8, .8, 1.2, 2.4, 1.8, 1]
  for (let i=0; i<weights.length; i++) {
    const delta = Math.log((x.features[i]+.02)/(y.features[i]+.02))
    const w = weights[i] * (live && delta < 0 && i < 3 ? .12 : 1)
    loss += w * Math.min(6, delta*delta)
    weight += w
  }
  let ctx = 0, seen = 0
  for (const [id, a] of Object.entries(x.context)) {
    const b = y.context[id]
    if (!b) continue
    for (const key of ['start', 'after', 'delta', 'changed']) {
      const u = a[key], v = b[key]
      if (missing(u) || missing(v)) continue
      if (Number.isFinite(+u) && Number.isFinite(+v)) {
        const scale = key === 'delta' ? 1 : Math.max(1, Math.abs(+v)*.1)
        ctx += Math.min(1, Math.abs(u-v) / scale)
      } else ctx += u === v ? 0 : 1
      seen++
    }
  }
  return Math.sqrt(loss / weight + (seen ? .65*ctx/seen : 0))
}
export function predict(event, examples) {
  const live = event.reason === 'open'
  const ranked = new Map()
  for (const y of examples) {
    const d = distance(event, y, live)
    if (d < (ranked.get(y.label) ?? Infinity)) ranked.set(y.label, d)
  }
  const [[label, best] = [], [, second] = []] = [...ranked].sort((a,b) => a[1]-b[1])
  if (!label || best > .62 || second - best < .07) return { fixture: 'Unclassified', confidence: 0 }
  const count = examples.filter(x => x.label === label).length
  const confidence = Math.round(Math.min(live ? 83 : 97, 76 + count*6) *
    Math.exp(-1.75*best) * Math.min(1, ((second ?? 2)-best)/.35))
  return { fixture: confidence < 35 ? 'Unclassified' : label, confidence }
}
