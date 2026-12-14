// Rebuild the documentation from a blank, offline browser profile and a
// synthetic in-memory database. No live HA connection or external assets.
import { chromium } from 'playwright'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { Store } from '../src/store.js'
import { server } from '../src/http.js'
import { seedDemo, demoNow } from '../src/demo.js'

process.env.TZ='UTC'
const path = file=>fileURLToPath(new URL('../../'+file,import.meta.url))
const db=new Store(':memory:')
const runtime={catalog:seedDemo(db),zone:'UTC',synthetic:true}
const update=()=>{runtime.report=db.report(demoNow)}
update()
const app=server(db,runtime,update,true)
app.listen(0,'127.0.0.1')
await once(app,'listening')
const origin='http://127.0.0.1:'+app.address().port
let browser
try {
  await mkdir(path('docs'),{recursive:true})
  browser=await chromium.launch({headless:true,channel:process.env.DRIPDROP_BROWSER || undefined})
  const page=await browser.newPage({viewport:{width:1280,height:1010},deviceScaleFactor:1.5,
    colorScheme:'dark',locale:'en-US',timezoneId:'UTC',reducedMotion:'reduce'})
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(origin)
  await page.getByRole('heading',{name:'Upstairs shower'}).waitFor()
  await page.getByText('Possible extra draw',{exact:false}).waitFor()
  const save = (item,file)=>item.screenshot({path:path(file),animations:'disabled'})
  await save(page,'docs/session.png')
  await page.emulateMedia({colorScheme:'light'})
  await page.locator('#sessions button').filter({hasText:'Washing machine'}).first().click()
  await page.getByText('10 pulses',{exact:true}).waitFor()
  await page.locator('summary').click()
  assert.match(await page.locator('#snapshot').innerText(),/186/)
  await save(page.locator('#detail'),'docs/cycle.png')
  await page.locator('#today').click()
  await page.locator('#breakdown').waitFor()
  await save(page.locator('#breakdown'),'docs/breakdown.png')
  await page.locator('#breakdown .close').click()
  await page.locator('#configure').click()
  await page.locator('#settings').waitFor()
  assert.match(await page.locator('#picked').innerText(),/washer_power/)
  await save(page.locator('#settings'),'docs/context.png')
  await page.locator('#settings .close').click()
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.evaluate(()=>document.body.scrollWidth<=window.innerWidth),true)
  assert.deepEqual(errors,[])

  // Export the App Store artwork from the same vector mark as the Ingress UI.
  const brand=await browser.newPage({viewport:{width:512,height:512},deviceScaleFactor:1})
  const svg=await page.locator('h1 svg').evaluate(e=>e.outerHTML)
  await brand.setContent('<style>body{margin:0;display:grid;place-items:center}svg{width:456px;height:512px}</style>'+svg)
  await brand.screenshot({path:path('dripdrop/icon.png'),omitBackground:true})
  const banner=await readFile(path('docs/banner.svg'),'utf8')
  await brand.setViewportSize({width:1200,height:256})
  await brand.setContent('<style>body{margin:0}</style>'+banner)
  await brand.screenshot({path:path('dripdrop/logo.png'),omitBackground:true})
  console.log('Synthetic screenshots, App artwork and mobile layout verified.')
} finally {
  await browser?.close()
  app.close()
  db.db.close()
}
