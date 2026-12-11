import {io} from 'socket.io-client'
import axios from 'axios'
import {initialData} from './mockData'
import type {PortData} from '../types'

const base=import.meta.env.VITE_API_URL||'http://localhost:5000'
export const http=axios.create({baseURL:base,timeout:20000})
const TOKEN='portsync-token'
const token=()=>localStorage.getItem(TOKEN)
/** Demo mode = signed in while the backend was unreachable. Only then are changes simulated locally. */
export const isDemoMode=()=>!token()

let memory:PortData=JSON.parse(JSON.stringify(initialData))
let online=false
export const isApiOnline=()=>online
export function replaceDemoState(next:PortData){memory=JSON.parse(JSON.stringify(next))}

http.interceptors.request.use(config=>{const t=token();if(t)config.headers.Authorization=`Bearer ${t}`;return config})
http.interceptors.response.use(r=>r,error=>{
 if(error.response?.status===401&&!error.config?.url?.includes('/auth/login')){localStorage.removeItem(TOKEN);window.dispatchEvent(new Event('portsync:unauthorized'))}
 return Promise.reject(error)
})

const message=(e:any)=>e?.response?.data?.error||(e?.response?`Request failed (${e.response.status})`:'The PortSync backend is unreachable. Nothing was changed.')

export async function login(email:string,password:string):Promise<{name?:string;error?:string}>{
 localStorage.removeItem(TOKEN)
 try{const r=await http.post('/api/auth/login',{email,password},{timeout:4500});localStorage.setItem(TOKEN,r.data.token);return {name:r.data.user.name}}
 catch(e:any){return e.response?{error:message(e)}:{}}
}
export function clearSession(){localStorage.removeItem(TOKEN)}

async function get<T=any>(path:string,fallback:T):Promise<T>{try{const r=await http.get(path);online=true;return r.data}catch{online=false;return fallback}}

/** Sends a change to the backend. Server rejections are returned as {error}; they are never replaced with demo results. */
async function send<T=any>(method:'post'|'patch',path:string,body:any,demo:()=>T):Promise<any>{
 try{const r=await http.request({method,url:path,data:body});online=true;return r.data}
 catch(e:any){if(!e.response&&isDemoMode()){online=false;return demo()}return {error:message(e)}}
}

export async function loadPortData():Promise<PortData>{
 const [ships,docks,fleet,containers,warehouses,dispatches,alerts,analytics]=await Promise.all([
 get('/api/ships',memory.ships),get('/api/docks',memory.docks),get<any>('/api/fleet',{vehicles:memory.vehicles,drivers:memory.drivers,cranes:memory.cranes}),get('/api/containers',memory.containers),get('/api/warehouses',memory.warehouses),get('/api/dispatch',memory.dispatches),get('/api/alerts',memory.alerts),get<any>('/api/analytics',{})]);
 const {vehicles,drivers,cranes}=fleet
 memory={...memory,ships,docks,cranes,vehicles,drivers,containers,warehouses,dispatches,alerts};
 const occupied=docks.filter((d:any)=>d.status==='occupied').length;
 memory.kpis={activeShips:ships.filter((s:any)=>['berthed','arrived','approaching'].includes(s.status)).length,dockOccupancy:docks.length?Math.round(occupied/docks.length*100):0,availableVehicles:vehicles.filter((v:any)=>v.status==='available').length,totalVehicles:vehicles.length,pendingContainers:containers.filter((c:any)=>c.status!=='delivered').length,portHealth:87,...(analytics?.kpis||{})};
 return JSON.parse(JSON.stringify(memory));
}

export async function registerShip(payload:any){
 const cargo=Number(payload.cargo)
 return send('post','/api/ships',{...payload,cargo,eta:payload.eta||undefined,containerCount:Math.min(cargo,200)},()=>{const item={id:`SHIP-${String(memory.ships.length+1).padStart(3,'0')}`,...payload,cargo,status:'approaching',dock:null};memory.ships.unshift(item);return item})
}

export async function recommendAllocation(shipId:string){return send('post','/api/allocation/optimize',{shipId},()=>{const ship=memory.ships.find(s=>s.id===shipId)||memory.ships[0];const dock=memory.docks.find(d=>d.status==='available');const crane=memory.cranes.find(c=>c.status==='available');const vehicle=memory.vehicles.find(v=>v.status==='available'&&v.fuel>40);const driver=memory.drivers.find(d=>d.status==='available');if(!dock||!crane||!vehicle||!driver)return {error:'No complete resource combination is available in the demo data.'};const rec={id:`ALLOC-${Date.now()}`,shipId:ship?.id,shipName:ship?.name,score:null,eta:'Demo only',resources:{Dock:dock.id,Crane:crane.id,Vehicle:vehicle.id,Driver:driver.id},reasons:['Offline demo selection: first available resources, not an optimized result'],alternatives:[],approved:false};memory.allocations.unshift(rec);return rec})}

export async function approveAllocation(id:string){return send('post','/api/allocation/confirm',{allocationId:id},()=>{const a=memory.allocations.find(x=>x.id===id);if(!a)return {error:'Recommendation not found'};a.approved=true;const set=(list:any[],ref:string,patch:any)=>{const x=list.find(i=>i.id===ref);if(x)Object.assign(x,patch)};set(memory.docks,a.resources.Dock,{status:'occupied',ship:a.shipName});set(memory.cranes,a.resources.Crane,{status:'busy'});set(memory.vehicles,a.resources.Vehicle,{status:'busy'});set(memory.drivers,a.resources.Driver,{status:'busy'});set(memory.ships,a.shipId,{status:'berthed',dock:a.resources.Dock});return a})}

export async function rejectAllocation(id:string){return send('post',`/api/allocation/${id}/cancel`,{},()=>({id}))}

export async function updateContainer(id:string,status:string){return send('patch',`/api/containers/${id}/status`,{status},()=>{const c=memory.containers.find(x=>x.id===id);if(c){c.status=status;c.history=[...(c.history||[]),`Status updated to ${status}`]}return c})}

export async function createDispatch(payload:any){return send('post','/api/dispatch',payload,()=>{const d={id:`DSP-${Date.now().toString().slice(-4)}`,...payload,status:'scheduled',gatePass:'Pending'};memory.dispatches.unshift(d);return d})}

export async function issueGatePass(id:string){return send('post',`/api/dispatch/${id}/gate-pass`,{},()=>{const d=memory.dispatches.find(x=>x.id===id);if(d)d.gatePass='Generated';return d})}
export async function updateDispatch(id:string,status:string){return send('patch',`/api/dispatch/${id}/status`,{status},()=>{const d=memory.dispatches.find(x=>x.id===id);if(d)d.status=status;return d})}

export async function runScenario(scenario:string){return send('post','/api/simulation/events',{type:scenario},()=>{if(scenario==='crane-breakdown'){const crane=memory.cranes.find(c=>c.status==='available');if(!crane)return {title:'No available crane',summary:'All cranes are already assigned or unavailable.',impact:[],recommendation:'Review the maintenance roster.'};crane.status='maintenance';const alt=memory.cranes.find(c=>c.id!==crane.id&&c.status==='available'&&c.health>=70);return {title:`${crane.id} breakdown simulated`,summary:`${crane.id} has been marked unavailable in the offline demo.`,impact:[{label:'Affected asset',value:crane.id},{label:'New status',value:'Maintenance'},{label:'Eligible alternatives',value:alt?.id||'None'}],recommendation:alt?`Consider ${alt.id} as a replacement after compatibility checks.`:'Review berth sequence and maintenance priority.'}}if(scenario==='ship-delay'){const ship=memory.ships.find(s=>s.status==='approaching');if(!ship)return {title:'No approaching ship',summary:'There is no approaching vessel in the current schedule.',impact:[],recommendation:'Register an incoming vessel first.'};ship.eta=`${ship.eta} (+30 min)`;return {title:`${ship.name} delay simulated`,summary:'A 30-minute delay has been applied in the offline demo schedule.',impact:[{label:'Affected vessel',value:ship.name},{label:'ETA impact',value:'+30 minutes'}],recommendation:'Recalculate berth sequence and notify yard/dispatch teams.'}}return {title:'Unsupported scenario',summary:'Choose a supported scenario.',impact:[],recommendation:'Use crane breakdown or ship arrival delay.'}})}

/** Live-state controls. These need the backend; the offline demo handles them in the page. */
export async function simulationEvent(type:string){return send('post','/api/simulation/events',{type},()=>({error:'Backend unreachable'}))}
export async function simulationControl(body:{action?:'start'|'pause';speed?:number}){return send('post','/api/simulation/control',body,()=>({}))}
export async function resetSimulation(){return send('post','/api/simulation/reset',{},()=>({}))}

/** ML predictions from the Python AI service, through the backend. There is no offline fallback: a prediction is never invented. */
export async function predict(kind:'ship-delay'|'maintenance'|'demand',body:any){
 if(isDemoMode())return {error:'Predictions need the PortSync backend and AI service. Sign in while they are running.'}
 try{const r=await http.post(`/api/predictions/${kind}`,body,{timeout:30000});online=true;return r.data}
 catch(e:any){const d=e?.response?.data?.details;const detail=Array.isArray(d)?d.map((x:any)=>x?.msg?`${x.loc?.[x.loc.length-1]??'input'}: ${x.msg}`:String(x)).join('; '):typeof d==='string'?d:'';return {error:message(e)+(detail?`: ${detail}`:'')}}
}

const LIVE_EVENTS=['ship_arrived','ship_updated','dock_allocated','dock_status_changed','crane_status_changed','vehicle_location_updated','vehicle_status_changed','allocation_created','allocation_updated','container_status_changed','warehouse_capacity_warning','dispatch_created','dispatch_updated','dispatch_completed','maintenance_alert','simulation_event','simulation_reset']

export function connectLive(onEvent:(event:any)=>void){
 if(isDemoMode())return ()=>{}
 const socket=io(base,{transports:['websocket','polling'],timeout:4500,auth:cb=>cb({token:token()})});
 socket.on('connect',()=>onEvent({type:'connection',online:true}));socket.on('disconnect',()=>onEvent({type:'connection',online:false}));
 LIVE_EVENTS.forEach(e=>socket.on(e,(data:any)=>onEvent({type:e,data})));
 return ()=>{socket.disconnect()};
}
