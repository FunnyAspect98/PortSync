import {useMemo,useState} from 'react'
import {Activity,AlertTriangle,Clock3,LineChart,RefreshCw,Wrench} from 'lucide-react'
import {Area,ComposedChart,CartesianGrid,Line,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts'
import {predict} from '../services/api'
import type {PortData} from '../types'
import {Heading,Status} from '../components/PortComponents'

/*
 AI Insights: live predictions from the Python AI service (through the backend).
 PortSync does not record weather, channel traffic, or some equipment readings (age, temperature,
 vibration, days since service), so the operator enters those. Nothing on this page is invented:
 if the service is unavailable, the error is shown instead of a result.
*/

const PRIORITY:Record<string,number>={high:3,medium:2,low:1}
const pct=(p:number)=>`${Math.round(p*100)}%`
const tooltip={background:'var(--surface)',border:'1px solid var(--border)',borderRadius:10,color:'var(--text)'}

/** Risk badge in the site's status style: low = green, medium = amber, high = red. */
function Risk({level}:{level:string}){const c=level==='high'?'bad':level==='medium'?'warn':'good';return <span className={`status ${c}`}><i/>{level}</span>}
function Note({text}:{text?:string}){return text?<p className="micro-note">{text}</p>:null}
function ErrorNote({text}:{text?:string}){return text?<div className="warning-note"><AlertTriangle size={14}/> {text}</div>:null}
function Num({label,value,onChange,min,max,step=1,hint}:{label:string;value:number;onChange:(v:number)=>void;min:number;max:number;step?:number;hint?:string}){
 return <label>{label}<input type="number" min={min} max={max} step={step} value={value} onChange={e=>onChange(Number(e.target.value))}/>{hint&&<small className="muted">{hint}</small>}</label>
}

// ---------------------------------------------------------------- ship delay
function DelayPanel({data}:{data:PortData}){
 const [weather,setWeather]=useState(3),[traffic,setTraffic]=useState(4),[history,setHistory]=useState(20)
 const [rows,setRows]=useState<any[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('')
 const ships=data.ships.filter(s=>s.status==='approaching')
 async function run(){
  setBusy(true);setError('')
  const out=await Promise.all(ships.map(async s=>{
   const eta=s.etaAt?new Date(s.etaAt):new Date()
   const body={ship_id:s.id,eta_hour:eta.getHours(),day_of_week:(eta.getDay()+6)%7,priority:PRIORITY[s.priority]??2,
    historical_delay_avg:history,weather_score:weather,traffic_score:traffic}
   return {ship:s,result:await predict('ship-delay',body)}
  }))
  const failed=out.find(o=>o.result?.error)
  if(failed){setError(failed.result.error);setRows([])}else{setRows(out);setNote(out[0]?.result?.note||'')}
  setBusy(false)
 }
 return <section className="card">
  <div className="section-head"><div><h3><Clock3 size={16}/> Ship delay risk</h3><p>Predicted arrival delay for every approaching vessel</p></div><span className="tag ai-tag">LIVE MODEL</span></div>
  <div className="form-grid">
   <Num label="Weather (0 calm – 10 storm)" value={weather} onChange={setWeather} min={0} max={10} step={0.5} hint="Not recorded in PortSync: enter current conditions"/>
   <Num label="Channel traffic (0 – 10)" value={traffic} onChange={setTraffic} min={0} max={10} step={0.5} hint="Not recorded in PortSync: enter current conditions"/>
   <Num label="Typical past delay (minutes)" value={history} onChange={setHistory} min={0} max={240} hint="Average delay of comparable arrivals"/>
   <div className="form-actions"><button className="btn primary" disabled={busy||!ships.length} onClick={run}>{busy?<RefreshCw size={15} className="spin"/>:<Activity size={15}/>} {busy?'Predicting…':`Predict ${ships.length} arrival${ships.length===1?'':'s'}`}</button></div>
  </div>
  {!ships.length&&<p className="muted">No approaching vessels right now. Register one in Ship Management.</p>}
  <ErrorNote text={error}/>
  {rows.length>0&&<div className="table-wrap"><table><thead><tr>{['Vessel','ETA','Priority','Predicted delay','80% range','P(delay > 45 min)','Risk'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
   {rows.map(({ship,result})=><tr key={ship.id}><td><b>{ship.name}</b><br/><small className="muted">{ship.id}</small></td><td>{ship.eta||'—'}</td><td>{ship.priority}</td>
    <td><b>{result.predicted_delay_minutes} min</b></td><td>{result.delay_range_minutes?.[0]}–{result.delay_range_minutes?.[1]} min</td>
    <td>{pct(result.delay_probability)}</td><td><Risk level={result.risk_category}/></td></tr>)}
  </tbody></table></div>}
  <Note text={note}/>
 </section>
}

// ---------------------------------------------------------------- equipment failure risk
function MaintenancePanel({data}:{data:PortData}){
 const cranes=data.cranes
 const [craneId,setCraneId]=useState(cranes[0]?.id||'')
 const crane=cranes.find(c=>c.id===craneId)
 const [form,setForm]=useState({age_years:8,temperature_c:70,vibration:3,days_since_maintenance:90})
 const [one,setOne]=useState<any>(null),[all,setAll]=useState<any[]>([]),[busy,setBusy]=useState(''),[error,setError]=useState('')
 const bodyFor=(c:any)=>({equipment_id:c.id,operating_hours:Number(c.operatingHours)||0,health_score:Number(c.health)||0,...form})
 const set=(k:string)=>(v:number)=>setForm({...form,[k]:v})
 async function checkOne(){
  if(!crane)return
  setBusy('one');setError('');const r=await predict('maintenance',bodyFor(crane))
  if(r?.error){setError(r.error);setOne(null)}else setOne(r)
  setBusy('')
 }
 async function scanAll(){
  setBusy('all');setError('')
  const out=await Promise.all(cranes.map(async c=>({crane:c,result:await predict('maintenance',bodyFor(c))})))
  const failed=out.find(o=>o.result?.error)
  if(failed){setError(failed.result.error);setAll([])}else setAll(out.sort((a,b)=>b.result.failure_risk-a.result.failure_risk))
  setBusy('')
 }
 return <section className="card">
  <div className="section-head"><div><h3><Wrench size={16}/> Equipment failure risk</h3><p>Health and operating hours come from PortSync; enter the other readings from the latest inspection</p></div><span className="tag ai-tag">LIVE MODEL</span></div>
  <div className="form-grid">
   <label>Crane<select value={craneId} onChange={e=>{setCraneId(e.target.value);setOne(null)}}>{cranes.map(c=><option key={c.id} value={c.id}>{c.id} · health {c.health} · {c.operatingHours ?? '?'} h · {c.status}</option>)}</select></label>
   <Num label="Age (years)" value={form.age_years} onChange={set('age_years')} min={0} max={50}/>
   <Num label="Temperature (°C)" value={form.temperature_c} onChange={set('temperature_c')} min={-20} max={150}/>
   <Num label="Vibration (0 – 10)" value={form.vibration} onChange={set('vibration')} min={0} max={10} step={0.5}/>
   <Num label="Days since last service" value={form.days_since_maintenance} onChange={set('days_since_maintenance')} min={0} max={3650}/>
   <div className="form-actions">
    <button className="btn secondary" disabled={!!busy||!cranes.length} onClick={scanAll}>{busy==='all'?<RefreshCw size={15} className="spin"/>:null} Scan all {cranes.length} cranes</button>
    <button className="btn primary" disabled={!!busy||!crane} onClick={checkOne}>{busy==='one'?<RefreshCw size={15} className="spin"/>:<Wrench size={15}/>} Check {craneId||'crane'}</button>
   </div>
  </div>
  <ErrorNote text={error}/>
  {one&&<div className="detail-grid">
   <div className="detail-cell"><small>FAILURE RISK · {one.equipment_id}</small><b style={{fontSize:24}}>{pct(one.failure_risk)}</b></div>
   <div className="detail-cell"><small>PRIORITY</small><span><Risk level={one.maintenance_priority}/></span></div>
   <div className="detail-cell" style={{gridColumn:'1/-1'}}><small>RECOMMENDATION</small><b>{one.inspection_recommendation}</b></div>
  </div>}
  {all.length>0&&<><p className="muted">All cranes, using the readings entered above for the values PortSync does not record. Ranked by risk.</p>
   <div className="table-wrap"><table><thead><tr>{['Crane','Status','Health','Operating hours','Failure risk','Priority'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
    {all.map(({crane:c,result:r})=><tr key={c.id}><td><b>{c.id}</b></td><td><Status value={c.status}/></td><td>{c.health}</td><td>{c.operatingHours}</td><td><b>{pct(r.failure_risk)}</b></td><td><Risk level={r.maintenance_priority}/></td></tr>)}
   </tbody></table></div></>}
  <Note text={(one||all[0]?.result)?.note}/>
 </section>
}

// ---------------------------------------------------------------- demand forecast
/** A clearly labelled SIMULATED history, so the forecast can be tried before real daily counts exist. */
function sampleHistory(days=42){
 const weekly=[1.2,1.0,0.9,0.9,1.1,1.4,1.3]   // Monday..Sunday
 const rows:string[]=[]
 const start=new Date();start.setHours(12,0,0,0);start.setDate(start.getDate()-days)
 let seed=7;const rand=()=>{seed=(seed*16807)%2147483647;return seed/2147483647-0.5}
 for(let i=0;i<days;i++){
  const d=new Date(start);d.setDate(start.getDate()+i)
  const ships=Math.max(0,Math.round(6*weekly[(d.getDay()+6)%7]+0.04*i+rand()*1.6))
  rows.push(`${d.toISOString().slice(0,10)},${ships},${Math.max(0,Math.round(ships*70+rand()*60))}`)
 }
 return 'date,ships,containers\n'+rows.join('\n')
}
function parseHistory(text:string){
 const lines=text.trim().split(/\r?\n/).filter(l=>l.trim()&&!/^date/i.test(l.trim()))
 return lines.map((l,i)=>{const [date,ships,containers]=l.split(',').map(x=>x.trim());
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||ships===undefined||containers===undefined)throw new Error(`Line ${i+1}: expected YYYY-MM-DD,ships,containers`)
  return {date,ships:Number(ships),containers:Number(containers)}})
}
function ForecastPanel(){
 const [text,setText]=useState(()=>sampleHistory()),[days,setDays]=useState(7)
 const [result,setResult]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const simulated=useMemo(()=>text===sampleHistory(),[text])
 async function run(){
  setError('');let history
  try{history=parseHistory(text)}catch(e:any){setError(e.message);return}
  setBusy(true);const r=await predict('demand',{history,days_ahead:days});setBusy(false)
  if(r?.error){setError(r.error);setResult(null)}else setResult(r)
 }
 const chart=(result?.forecast||[]).map((f:any)=>({date:f.date.slice(5),ships:f.expected_ships,low:f.ships_range?.[0],band:(f.ships_range?.[1]??0)-(f.ships_range?.[0]??0)}))
 return <section className="card">
  <div className="section-head"><div><h3><LineChart size={16}/> Demand forecast</h3><p>Expected vessels, containers and equipment needs for the coming days</p></div><span className="tag ai-tag">LIVE MODEL</span></div>
  <div className="form-grid">
   <label className="wide" style={{gridColumn:'1/-1'}}>Daily history (date,ships,containers · at least 14 days)
    <textarea rows={6} value={text} onChange={e=>setText(e.target.value)} style={{fontFamily:'monospace',fontSize:12,width:'100%',background:'var(--surface2)',color:'var(--text)',border:'1px solid var(--border)',borderRadius:7,padding:8}}/>
    {simulated&&<small className="muted">This is SIMULATED sample history for trying the forecast. Paste your port's daily counts to forecast real demand.</small>}
   </label>
   <Num label="Days ahead" value={days} onChange={setDays} min={1} max={30}/>
   <div className="form-actions"><button className="btn secondary" onClick={()=>setText(sampleHistory())}>Reset sample</button><button className="btn primary" disabled={busy} onClick={run}>{busy?<RefreshCw size={15} className="spin"/>:<LineChart size={15}/>} Forecast</button></div>
  </div>
  <ErrorNote text={error}/>
  {result&&<>
   <div className="chart-wrap"><ResponsiveContainer><ComposedChart data={chart}>
    <CartesianGrid stroke="var(--chart-grid)" vertical={false}/><XAxis dataKey="date" stroke="var(--muted)" tickLine={false} axisLine={false}/><YAxis stroke="var(--muted)" tickLine={false} axisLine={false} allowDecimals={false}/>
    <Tooltip contentStyle={tooltip}/>
    <Area type="monotone" dataKey="low" stackId="r" stroke="none" fill="transparent" name="Range low" legendType="none"/>
    <Area type="monotone" dataKey="band" stackId="r" stroke="none" fill="#35b7c7" fillOpacity={0.18} name="80% range width"/>
    <Line type="monotone" dataKey="ships" stroke="#35b7c7" strokeWidth={2} dot name="Expected ships"/>
   </ComposedChart></ResponsiveContainer></div>
   <div className="table-wrap"><table><thead><tr>{['Date','Ships','Ships range','Containers','Containers range','Cranes needed','Trucks needed'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>
    {result.forecast.map((f:any)=><tr key={f.date}><td>{f.date}</td><td><b>{f.expected_ships}</b></td><td>{f.ships_range?.[0]}–{f.ships_range?.[1]}</td><td><b>{f.expected_containers}</b></td><td>{f.containers_range?.[0]}–{f.containers_range?.[1]}</td><td>{f.est_cranes_needed}</td><td>{f.est_trucks_needed}</td></tr>)}
   </tbody></table></div>
   <Note text={result.note+(simulated?' The history used here is simulated.':'')}/>
  </>}
 </section>
}

// ---------------------------------------------------------------- page
export function AiInsights({data}:{data:PortData}){
 const alerts=data.alerts
 return <>
  <Heading eyebrow="PREDICTIVE OPERATIONS" title="AI Insights" desc="Delay, equipment-risk and demand predictions from the PortSync AI service, plus the live alert centre."/>
  <div className="insight-banner"><div className="insight-icon"><Activity/></div><div><b>Live model outputs</b><p>Every number below comes from the AI service when you run it. Until the models are trained on your port's records they use built-in synthetic data, so treat results as indicative; each result says which model answered.</p></div><span className="tag ai-tag">CONNECTED</span></div>
  <DelayPanel data={data}/>
  <MaintenancePanel data={data}/>
  <ForecastPanel/>
  <section className="card"><div className="section-head"><div><h3>Active alert centre</h3><p>Current operational events requiring attention</p></div><span className="alert-count">{alerts.length}</span></div>
   {alerts.map(a=><div className="alert-row expanded" key={a.id}><span className={`alert-symbol ${a.severity}`}><AlertTriangle size={16}/></span><div><b>{a.title}</b><span>{a.message}</span><small>{a.time} · {a.severity}</small></div></div>)}
  </section>
 </>
}
