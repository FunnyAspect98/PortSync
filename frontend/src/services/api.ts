import {io} from 'socket.io-client'
import axios from 'axios'
import {initialData} from './mockData'
import type {PortData} from '../types'
const base=import.meta.env.VITE_API_URL||'http://localhost:5000'
export const http=axios.create({baseURL:base,timeout:4500})
let memory:PortData=JSON.parse(JSON.stringify(initialData))
let online=false
const localDispatches:any[]=[]
const localContainerUpdates=new Map<string,any>()
export const isApiOnline=()=>online
export function replaceDemoState(next:PortData){memory=JSON.parse(JSON.stringify(next))}
async function get<T=any>(path:string,fallback:T):Promise<T>{try{const r=await http.get(path);online=true;return r.data}catch{online=false;return fallback}}
async function post<T=any>(path:string,body:any,fallback:()=>T):Promise<T>{try{const r=await http.post(path,body);online=true;return r.data}catch{online=false;return fallback()}}
export async function loadPortData():Promise<PortData>{
 const [ships,docks,cranes,vehicles,drivers,containers,warehouses,dispatches,alerts,analytics]=await Promise.all([
 get('/api/ships',memory.ships),get('/api/docks',memory.docks),get('/api/cranes',memory.cranes),get('/api/vehicles',memory.vehicles),get('/api/drivers',memory.drivers),get('/api/containers',memory.containers),get('/api/warehouses',memory.warehouses),get('/api/dispatches',memory.dispatches),get('/api/alerts',memory.alerts),get<any>('/api/analytics',{})]);
 const mergedContainers=containers.map((c:any)=>localContainerUpdates.has(c.id)?{...c,...localContainerUpdates.get(c.id)}:c)
 memory={...memory,ships,docks,cranes,vehicles,drivers,containers:mergedContainers,warehouses,dispatches:[...dispatches,...localDispatches.filter(x=>!dispatches.some((d:any)=>d.id===x.id))],alerts};
 const occupied=docks.filter((d:any)=>d.status==='occupied').length;
 memory.kpis={activeShips:ships.filter((s:any)=>['berthed','approaching'].includes(s.status)).length,dockOccupancy:docks.length?Math.round(occupied/docks.length*100):0,availableVehicles:vehicles.filter((v:any)=>v.status==='available').length,totalVehicles:vehicles.length,pendingContainers:containers.filter((c:any)=>c.status!=='delivered').length,portHealth:87,...(analytics?.kpis||{})};
 return JSON.parse(JSON.stringify(memory));
}
export async function registerShip(payload:any){return post('/api/ships',payload,()=>{const item={id:`SHIP-${String(memory.ships.length+1).padStart(3,'0')}`,...payload,cargo:Number(payload.cargo),status:'approaching',dock:null};memory.ships.unshift(item);return item})}
export async function recommendAllocation(shipId:string){return post<any>('/api/allocations/recommend',{shipId},()=>{const ship=memory.ships.find(s=>s.id===shipId)||memory.ships[0];const dock=memory.docks.find(d=>d.status==='available');const crane=memory.cranes.find(c=>c.status==='available');const vehicle=memory.vehicles.find(v=>v.status==='available'&&v.fuel>40);const driver=memory.drivers.find(d=>d.status==='available');const rec={id:`ALLOC-${Date.now()}`,shipId:ship?.id,shipName:ship?.name,score:91,eta:'4h 20m',resources:{Dock:dock?.id||'No suitable dock',Crane:crane?.id||'Pending',Vehicle:vehicle?.id||'Pending',Driver:driver?.id||'Pending'},reasons:['Dock capacity and draft are compatible','Crane is available with healthy equipment status','Vehicle fuel is above the operating threshold','Driver is available for the planned shift'],alternatives:memory.docks.filter(d=>d.status==='available').slice(1).map(d=>d.id),approved:false};memory.allocations.unshift(rec);return rec})}
export async function approveAllocation(id:string){return post('/api/allocations/approve',{allocationId:id},()=>{const a=memory.allocations.find(x=>x.id===id);if(a){a.approved=true;const d=memory.docks.find(x=>x.id===a.resources.Dock);if(d){d.status='occupied';d.ship=a.shipName}const s=memory.ships.find(x=>x.id===a.shipId);if(s){s.dock=a.resources.Dock;s.status='berthed'}}return a})}
export async function updateContainer(id:string,status:string){try{const r=await http.patch(`/api/containers/${id}/status`,{status});online=true;return r.data}catch{online=false;const c=memory.containers.find(x=>x.id===id);if(c){c.status=status;c.history=[...(c.history||[]),`Status updated to ${status}`];localContainerUpdates.set(id,{status,history:c.history})}return c}}
export async function runScenario(scenario:string){return post('/api/simulations',{scenario},()=>{if(scenario==='crane-breakdown'){const crane=memory.cranes.find(c=>c.status==='available');if(!crane)return {title:'No available crane',summary:'All cranes are already assigned or unavailable.',impact:[],recommendation:'Review the maintenance roster.'};crane.status='maintenance';const alt=memory.cranes.find(c=>c.id!==crane.id&&c.status==='available'&&c.health>=70);return {title:`${crane.id} breakdown simulated`,summary:`${crane.id} has been marked unavailable and excluded from new allocations.`,impact:[{label:'Affected asset',value:crane.id},{label:'New status',value:'Maintenance'},{label:'Eligible alternatives',value:alt?.id||'None'}],recommendation:alt?`Consider ${alt.id} as a replacement after compatibility checks.`:'Review berth sequence and maintenance priority.'}}if(scenario==='ship-delay'){const ship=memory.ships.find(s=>s.status==='approaching');if(!ship)return {title:'No approaching ship',summary:'There is no approaching vessel in the current schedule.',impact:[],recommendation:'Register an incoming vessel first.'};ship.eta=`${ship.eta} (+30 min)`;return {title:`${ship.name} delay simulated`,summary:'A 30-minute delay has been applied to the approaching vessel in the local demo schedule.',impact:[{label:'Affected vessel',value:ship.name},{label:'ETA impact',value:'+30 minutes'}],recommendation:'Recalculate berth sequence and notify yard/dispatch teams.'}}return {title:'Unsupported scenario',summary:'Choose a supported scenario.',impact:[],recommendation:'Use crane breakdown or ship arrival delay.'}})}
export async function createDispatch(payload:any){return post('/api/dispatch',{...payload},()=>{const d={id:`DSP-${Date.now().toString().slice(-4)}`,...payload,status:'scheduled',gatePass:'Pending'};memory.dispatches.unshift(d);localDispatches.unshift(d);return d})}
export async function addAlert(title:string,message:string,severity='info'){const a={id:`ALT-${Date.now()}`,title,message,severity,time:'Just now'};memory.alerts.unshift(a);return a}
export function connectLive(onEvent:(event:any)=>void){
 const socket=io(base,{transports:['websocket','polling'],reconnectionAttempts:2,timeout:2500,autoConnect:true});
 socket.on('connect',()=>onEvent({type:'connection',online:true}));socket.on('disconnect',()=>onEvent({type:'connection',online:false}));
 ['port:update','ship:update','container:update','resource:update','alert:new'].forEach(e=>socket.on(e,(data:any)=>onEvent({type:e,data})));
 return ()=>socket.disconnect();
}
