'use strict'
const $ = id => document.getElementById(id)
const canvas = document.querySelector('canvas')
let statusData, rows = [], selected, cut, catalog = [], chosen = new Set(), pages = [0]
const num = n => n.toLocaleString('en-US',{ maximumFractionDigits:3 })
const time = (t,withDate=false) => new Date(t).toLocaleString('en-US',{
  timeZone:statusData.zone, ...(withDate?{ month:'short', day:'numeric' }:{}),
  hour:'numeric', minute:'2-digit', second:'2-digit' })
const duration = s => s < 60 ? num(Math.round(s*10)/10)+' s' : Math.floor(Math.round(s)/60)+'m '+Math.round(s)%60+'s'
const nameOf = x => x.fixture === 'Unclassified' ? (x.kind === 'cycle' ? 'Possible cycle' : 'Unlabeled draw') : x.fixture
function node(tag,text,cls) {
  const el = document.createElement(tag)
  if (text != null) el.textContent = text
  if (cls) el.className = cls
  return el
}
function pair(a,b) {
  const row = node('div',null,'row')
  row.append(node('span',a),node('b',b))
  return row
}
function note(message) {
  $('notice').hidden = !message
  $('notice').textContent = message
}
function showError(error) {
  if ($('settings').open) $('problem').textContent = error.message
  else note(error.message)
}
window.addEventListener('unhandledrejection',e=>showError(e.reason))
async function api(route,data) {
  const response = await fetch('api/'+route,data === undefined ? {} : {
    method:'POST',headers:{ 'X-DripDrop':'1' },body:typeof data === 'string' ? data : JSON.stringify(data)
  })
  const result = await response.json()
  if (!response.ok) throw Error(result.error)
  return result
}

async function summary() {
  const s = statusData = await api('status')
  const connected = (s.online || s.demo) && s.available
  $('connection').textContent = s.synthetic ? 'Demo data' : s.demo ? 'CSV replay' : !s.online ? 'Reconnecting' : !s.mqtt ? 'MQTT offline' : 'Connected'
  $('source').textContent = s.synthetic ? 'Simulated flow' : s.demo ? 'Flow at export' : 'Current flow'
  $('flow').textContent = connected ? num(s.gpm)+' GPM' : 'No data'
  $('active').textContent = !connected ? 'Source unavailable' : s.active ? nameOf(s.active)+' · '+s.active.confidence+'%' : 'No active draw'
  for (const key of ['today','week']) {
    $(key).querySelector('strong').textContent = num(s[key].gallons)+' gal'
    $(key).onclick = () => {
      $('period').textContent = key==='today'?'Today by fixture':'This week by fixture'
      const items = Object.entries(s[key].fixtures).sort((a,b)=>b[1]-a[1])
      $('totals').replaceChildren(...items.map(([name,v])=>pair(name,num(v)+' gal')))
      if (!items.length) $('totals').textContent = 'No recorded draws'
      $('breakdown').showModal()
    }
  }
  $('today').querySelector('span').textContent = new Date(s.now).toLocaleDateString('en-US',{timeZone:s.zone,weekday:'long',month:'short',day:'numeric'})
  const flags = Object.keys(s.flags)
  $('alerts').textContent = !connected ? 'Offline' : flags.length ? flags.length+' active' : 'Clear'
  $('alerts').classList.toggle('warn',!connected || flags.length>0)
  $('connection').classList.toggle('good',Boolean(connected && (s.mqtt || s.demo)))
  $('coverage').textContent = Math.round(s.coverage*100)+'% coverage · 24h'
  const warnings = flags.map(k=>s.rules[k]+' · '+Object.entries(s.flags[k]).map(([k,v])=>k.replaceAll('_',' ')+' '+v).join(', '))
  if (!connected) warnings.unshift('Live monitoring is unavailable. Showing the last stored data.')
  if (s.ltsError) warnings.push('Hourly statistics are unavailable. Retrying automatically.')
  if (!s.mqtt && !s.demo) warnings.push('Waiting for MQTT. Data collection can continue while the broker is offline.')
  $('warnings').replaceChildren(...warnings.map(x=>node('div',x)))
  $('warnings').hidden = !warnings.length
  $('labels').replaceChildren(...s.examples.map(x=>new Option(x,x)))
  $('footer').textContent = [s.zone,num(s.hours)+' hourly observations',
    s.synthetic?'Synthetic demo · edits reset on exit':s.demo?'Temporary replay · edits reset on exit':'Stored locally',s.baseline?'Unusual above '+s.baseline.limit+' gal this hour':'Learning hourly usage'].join('  ·  ')
}

function draw() {
  if (!selected) return
  const {t,end,wave,peak,overlaps} = selected
  const w=canvas.clientWidth,h=canvas.clientHeight, ratio=window.devicePixelRatio
  canvas.width = w*ratio
  canvas.height = h*ratio
  const ctx = canvas.getContext('2d')
  ctx.scale(ratio,ratio)
  const colors = getComputedStyle(document.body)
  const color = key=>colors.getPropertyValue('--'+key)
  const base=h-32, top=14, max=Math.max(.05,peak*1.12)
  const X = point=>44+(w-56)*(point-t)/Math.max(1,end-t)
  const Y = v=>base-(base-top)*v/max
  ctx.font='12px system-ui'
  ctx.fillStyle=color('soft')
  for (let i=0;i<=4;i++) {
    const v = max*i/4
    ctx.strokeStyle=color('line')
    ctx.beginPath(); ctx.moveTo(44,Y(v)); ctx.lineTo(w-12,Y(v)); ctx.stroke()
    ctx.fillText(v.toFixed(peak < .1?3:2),0,Y(v)+4)
  }
  ctx.fillText('0 s',44,h-9)
  ctx.textAlign='center'
  ctx.fillText(duration((end-t)/2000),X((t+end)/2),h-9)
  ctx.textAlign='right'
  ctx.fillText(duration((end-t)/1000),X(end),h-9)
  ctx.beginPath()
  ctx.moveTo(44,base)
  for (let i=0;i<wave.length;i++) {
    ctx.lineTo(X(wave[i][0]),Y(wave[i][1]))
    ctx.lineTo(X(wave[i+1]?.[0] ?? end),Y(wave[i][1]))
  }
  ctx.lineTo(X(end),base)
  const gradient = ctx.createLinearGradient(0,top,0,base)
  gradient.addColorStop(0,'#0096ff66'); gradient.addColorStop(1,'#0096ff0c')
  ctx.fillStyle=gradient; ctx.fill()
  ctx.strokeStyle=color('blue'); ctx.lineWidth=2; ctx.stroke()
  ctx.fillStyle='#f49c2759'
  for (const o of overlaps) ctx.fillRect(X(o.t),top,X(o.end)-X(o.t),Y(o.base)-top)
  if (cut) {
    ctx.strokeStyle=color('warn')
    ctx.beginPath();ctx.moveTo(X(cut),top);ctx.lineTo(X(cut),base);ctx.stroke()
  }
}
new ResizeObserver(draw).observe(canvas)
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',draw)
canvas.onclick = e=>{
  if (!selected || selected.reason==='open') return
  const x=(e.offsetX-44)/(canvas.clientWidth-56)
  if (x<=0 || x>=1) return
  cut = Math.round(selected.t + x*(selected.end-selected.t))
  const v=selected.wave.findLast(([t])=>t<=cut)?.[1] ?? 0
  $('cursor').textContent = time(cut)+' · '+num(v)+' GPM'
  $('split').disabled=false
  draw()
}

function paintList() {
  $('sessions').replaceChildren(...rows.map(x=>{
    const b=node('button')
    b.append(pair(nameOf(x),num(x.gallons)+' gal'),node('small',time(x.t,true)+' · '+duration(x.seconds)))
    b.setAttribute('aria-pressed',x.t===selected?.t)
    b.onclick=()=>select(x.t)
    return b
  }))
  $('newer').disabled = pages.length===1
  $('older').disabled = rows.length<35
}
async function select(t) {
  const x = selected = await api('event?t='+t)
  paintList()
  const live = x.reason==='open'
  $('editor').hidden=false
  $('heading').textContent=nameOf(x)
  $('kind').textContent=live?'In progress':x.bursts.length>1?x.bursts.length+' pulses':x.overlaps.length?'Overlap':'Single draw'
  $('timing').textContent=time(x.t,true)+' – '+time(x.end)+(x.label?' · Labeled':x.confidence?' · '+x.confidence+'% confidence':'')+(x.reason==='gap'?' · Interrupted':'')
  $('gal').textContent=num(x.gallons)+' gal'
  $('duration').textContent=duration(x.seconds)
  $('peak').textContent=num(x.peak)+' GPM'
  $('fixture').value=x.label
  $('mode').value=x.mode
  $('form').hidden=live
  $('extras').replaceChildren(...x.overlaps.map((o,i)=>{
    const label=node('label','Possible extra draw at '+time(o.t)+' · ~'+num(o.gallons)+' gal')
    const input=node('input')
    input.maxLength=60
    input.placeholder='Optional fixture'
    input.setAttribute('list','labels')
    input.value=x.extra[i] ?? ''
    label.append(input)
    return label
  }))
  $('merge').disabled=!x.next
  $('merge').textContent=x.next?'Merge with '+time(x.next,true):'Merge with next'
  $('snapshot').replaceChildren(...Object.entries(x.context).map(([id,v])=>pair(id,
    v.start+' → '+v.after+(v.delta!=null?' ('+v.delta+')':v.changed?' · changed':''))))
  if (!Object.keys(x.context).length) $('snapshot').textContent='No context recorded for this session.'
  cut=null
  $('cursor').textContent=live?'Live draw · editing available when complete':'Select the graph to place a split.'
  $('split').disabled=true
  draw()
}
async function load(t) {
  rows=await api('sessions?before='+pages.at(-1))
  if (rows.length) await select(rows.find(r=>r.t===t)?.t ?? rows[0].t)
  else {
    selected=null
    paintList()
    $('editor').hidden=true
    $('heading').textContent='No sessions yet'
    $('kind').textContent=''
    $('timing').textContent='Waiting for a draw. Older CSV history can be imported in Settings.'
  }
}
$('older').onclick=()=>{ pages.push(rows.at(-1).t); return load() }
$('newer').onclick=()=>{ pages.pop(); return load() }
$('latest').onclick=()=>{ pages=[0]; return load() }
async function edit(action,fields) {
  const t=selected.t
  if (action!=='label' && !confirm('This changes session boundaries and clears the affected labels. Continue?')) return
  await api('edit',{t,action,...fields})
  await summary()
  await load(t)
  note(action==='label'?'Saved. Fixture estimates have been updated.':'Session boundaries updated. Raw flow is unchanged.')
}
$('form').onsubmit=e=>{
  e.preventDefault()
  return edit('label',{label:$('fixture').value,mode:$('mode').value,
    extra:Array.from($('extras').querySelectorAll('input'),el=>el.value)})
}
$('split').onclick=()=>edit('split',{at:cut})
$('merge').onclick=()=>edit('merge',{next:selected.next})
document.querySelectorAll('.close').forEach(b=>b.onclick=()=>b.closest('dialog').close())
function options() {
  const q=$('search').value.toLowerCase()
  const matches=catalog.filter(([id,name])=>!chosen.has(id)&&(id+' '+name).toLowerCase().includes(q)).slice(0,60)
  $('options').replaceChildren(...matches.map(([id,name])=>{
    const b=node('button','+ '+name+' · '+id)
    b.onclick=()=>{chosen.add(id);options()}
    return b
  }))
  $('picked').replaceChildren(...[...chosen].map(id=>{
    const b=node('button',id+' ×')
    b.onclick=()=>{chosen.delete(id);options()}
    return b
  }))
  const old=$('away').value
  $('away').replaceChildren(new Option('Disabled',''),...[...chosen].map(id=>new Option(id,id)))
  if (chosen.has(old)) $('away').value=old
}
$('configure').onclick=async()=>{
  $('problem').textContent=''
  $('settings').showModal()
  $('search').value=''
  const {entities,away,awayState}=statusData.settings
  chosen=new Set(entities)
  $('awayState').value=awayState
  options()
  $('away').value=away
  catalog=await api('entities')
  options()
}
$('search').oninput=options
$('save').onclick=async()=>{
  await api('settings',{entities:[...chosen],away:$('away').value,awayState:$('awayState').value})
  $('settings').close()
  await summary()
  note('Context settings saved.')
}
$('import').onclick=async()=>{
  const file=$('csv').files[0]
  if (!file) throw Error('Choose a history.csv file first')
  const result=await api('import',await file.text())
  $('settings').close()
  await summary()
  pages=[0]
  await load()
  note('Imported '+result.added+' raw changes and processed '+result.hours+' hourly means.')
}
async function init() {
  await summary()
  await load()
  setInterval(async()=>{
    await summary()
    if (pages.length===1) {
      const fresh=await api('sessions')
      if (!selected || selected.reason==='open') await load(selected?.t)
      else if (fresh.some(x=>x.t===selected.t)) { rows=fresh; paintList() }
    }
  },10000)
}
init()
