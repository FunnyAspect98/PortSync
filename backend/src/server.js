import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import mongoose from 'mongoose'
import { seed, state } from './store.js'
import { recommendAllocation } from './services/allocation.js'
import { runSimulation } from './services/simulation.js'
import { Ship, Dock, Crane, Vehicle, Driver, Container, Warehouse, Allocation } from './models/index.js'

const app=express()
app.use(cors({origin:process.env.CLIENT_ORIGIN||'http://localhost:5173'}))
app.use(express.json())
seed()

app.get('/api/health',(req,res)=>res.json({status:'ok',service:'PortSync API',database:mongoose.connection.readyState===1?'mongodb':'demo-memory'}))
app.get('/api/dashboard',(req,res)=>{
 const activeShips=state.ships.filter(s=>['berthed','approaching'].includes(s.status)).length
 const occupied=state.docks.filter(d=>d.status==='occupied').length
 res.json({kpis:{activeShips,dockOccupancy:Math.round(occupied/state.docks.length*100),availableVehicles:state.vehicles.filter(v=>v.status==='available').length,totalVehicles:state.vehicles.length,pendingContainers:state.containers.filter(c=>c.status!=='delivered').length,portHealth:87},...state})
})
app.get('/api/ships',(req,res)=>res.json(state.ships))
app.post('/api/ships',(req,res)=>{
 const {name,cargo,priority,eta}=req.body
 if(!name||!Number.isFinite(Number(cargo)))return res.status(400).json({error:'Valid vessel name and cargo volume are required.'})
 const ship={id:`SHIP-${String(state.ships.length+1).padStart(3,'0')}`,name,cargo:Number(cargo),priority:priority||'medium',eta:eta||'TBC',status:'approaching',dock:null}
 state.ships.push(ship);res.status(201).json(ship)
})
app.get('/api/docks',(req,res)=>res.json(state.docks))
app.get('/api/cranes',(req,res)=>res.json(state.cranes))
app.get('/api/vehicles',(req,res)=>res.json(state.vehicles))
app.get('/api/drivers',(req,res)=>res.json(state.drivers))
app.get('/api/containers',(req,res)=>res.json(state.containers))
app.get('/api/containers/:id',(req,res)=>{const c=state.containers.find(x=>x.id===req.params.id||x.booking===req.params.id);c?res.json(c):res.status(404).json({error:'Container not found'})})
app.get('/api/warehouses',(req,res)=>res.json(state.warehouses))
app.get('/api/dispatches',(req,res)=>res.json(state.dispatches))
app.get('/api/alerts',(req,res)=>res.json(state.alerts))
app.post('/api/allocations/recommend',(req,res)=>res.json(recommendAllocation(state,req.body.shipId)))
app.post('/api/allocations/approve',(req,res)=>{
 const a=state.allocations.find(x=>x.id===req.body.allocationId)
 if(!a)return res.status(404).json({error:'Allocation not found'})
 if(a.approved)return res.status(409).json({error:'Allocation already approved'})
 const dock=state.docks.find(x=>x.id===a.resources.Dock)
 if(!dock||dock.status!=='available')return res.status(409).json({error:'Selected dock is no longer available. Generate a new recommendation.'})
 dock.status='occupied';dock.ship=a.shipName;dock.crane=a.resources.Crane
 const crane=state.cranes.find(x=>x.id===a.resources.Crane);if(crane)crane.status='busy'
 const vehicle=state.vehicles.find(x=>x.id===a.resources.Vehicle);if(vehicle)vehicle.status='busy'
 const driver=state.drivers.find(x=>x.id===a.resources.Driver);if(driver)driver.status='busy'
 const ship=state.ships.find(x=>x.id===a.shipId);if(ship){ship.dock=dock.id;ship.status='berthed'}
 a.approved=true
 res.json(a)
})
app.post('/api/simulations',(req,res)=>{
 const result=runSimulation(state,req.body.scenario)
 state.alerts.unshift({id:`ALT-${Date.now()}`,title:result.title,message:result.summary,severity:'warning',time:'Just now'})
 res.json(result)
})
app.get('/api/analytics',(req,res)=>res.json({utilization:{docks:76,cranes:82,vehicles:68,warehouse:76},note:'Simulated prototype metrics; calculate from measured events for final reporting.'}))

// Optional MongoDB connection. The runnable demo API remains in-memory until persistence is implemented.
if(process.env.MONGODB_URI){
 mongoose.connect(process.env.MONGODB_URI).then(()=>console.log('MongoDB connected')).catch(e=>console.error('MongoDB connection failed:',e.message))
}
const port=process.env.PORT||5000
app.listen(port,()=>console.log(`PortSync API listening on http://localhost:${port}`))
