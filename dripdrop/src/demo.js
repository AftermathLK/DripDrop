import { tick, MIN, DAY, HOUR } from './flow.js'

// A fixed, fictional Wednesday. No network calls, private CSVs or saved labels.
export const demoNow = Date.parse('2025-06-18T20:00:00Z')
const day = demoNow - 20*HOUR
const clock = (hour,minute=0) => day + hour*HOUR + minute*MIN
const devices = new Map([
  ['light.bathroom',{name:'Bathroom light',state:'off'}],
  ['binary_sensor.bathroom_motion',{name:'Bathroom motion',state:'off'}],
  ['sensor.bathroom_humidity',{name:'Bathroom humidity',state:'48'}],
  ['sensor.washer_power',{name:'Laundry power',state:'1'}],
  ['switch.dishwasher',{name:'Dishwasher plug',state:'off'}],
  ['zone.home',{name:'People at home',state:'2'}]
])

export function seedDemo(store) {
  const ticks=[tick(day-3*DAY,0)], labels=[], context=[], hours=[]
  const entities=[...devices.keys()]
  store.configure({entities,away:'zone.home',awayState:'0'},devices,day-3*DAY)
  const state=(id,t,value)=>context.push({id,t,value})
  function draw(t,label,rates,step,extra=[]) {
    rates.forEach((v,i)=>ticks.push(tick(t+i*step*1000,v)))
    ticks.push(tick(t+rates.length*step*1000,0))
    if(label) labels.push({action:'label',t,label,extra})
  }
  function shower(t,overlap=false) {
    state('light.bathroom',t-MIN,'on')
    state('binary_sensor.bathroom_motion',t-3000,'on')
    state('sensor.bathroom_humidity',t+MIN,59)
    state('sensor.bathroom_humidity',t+12*MIN,48)
    state('light.bathroom',t+10*MIN,'off')
    state('binary_sensor.bathroom_motion',t+10*MIN,'off')
    const rates=Array.from({length:96},(_,i)=>{
      const base=2.05+.17*Math.sin(i/3.5)+.03*Math.sin(i*2.8)
      const extra=overlap && i>=43 && i<55 ? 1.88-.03*(i-43) : 0
      return +((base+extra)*Math.min(1,(i+1)/4,(96-i)/3)).toFixed(2)
    })
    draw(t,'Upstairs shower',rates,5,overlap?['Toilet']:[])
  }
  function washer(t) {
    state('sensor.washer_power',t-2000,8)
    state('sensor.washer_power',t+45000,186)
    state('sensor.washer_power',t+30*MIN,1)
    const delays=[0,58,123,181,248,303,364,430,490,552]
    delays.forEach((s,i)=>draw(t+1000*s,null,[2.35+.06*(i%4)], [15,10,5,10][i%4]))
    labels.push({action:'label',t,label:'Washing machine'})
  }
  for (let i=1;i<=30*24;i++) hours.push({t:day-i*HOUR,mean:((i*13)%17)/120})
  for(const h of [-48,-24,0]) {
    shower(clock(h+7,15))
    draw(clock(h+7,40),'Kitchen tap',[.55,1.25,1.18,.82,.41],6)
    draw(clock(h+8,20),'Toilet',[1.7,1.68,1.65,1.59,1.46,1.13],8)
    draw(clock(h+12,30),'Garden hose',[2.95,2.83,2.56,2.79,2.96,2.78],64)
    draw(clock(h+14,20),'Kitchen tap',[.2,.98,1.02,1.1,.53],4)
    washer(clock(h+16,12))
  }
  draw(clock(17,6),'Toilet',[1.8,1.6,1.35,1.27,.8],10)
  draw(clock(18,14),'Kitchen tap',[.4,1.3,1.12,.85,.9,.35],6)
  washer(clock(18,50))
  shower(clock(19,32),true)
  store.ingest({ticks,context,hours,through:demoNow})
  for(const label of labels)store.edit(label)
  return async()=>devices
}
