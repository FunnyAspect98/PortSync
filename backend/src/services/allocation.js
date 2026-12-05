const scoreDistance = (n)=>Math.max(0,100-n/5)
export function recommendAllocation(state,shipId){
 const ship=state.ships.find(s=>s.id===shipId)||state.ships.find(s=>!s.dock&&s.status==='approaching')
 if(!ship)return {error:'No unassigned approaching vessel is available for allocation.'}
 const docks=state.docks.filter(d=>d.status==='available')
 const cranes=state.cranes.filter(c=>c.status==='available'&&c.health>=70)
 const vehicles=state.vehicles.filter(v=>v.status==='available'&&v.fuel>=50&&v.health>=70)
 const drivers=state.drivers.filter(d=>d.status==='available')
 const warehouses=state.warehouses.filter(w=>(w.capacity-w.used)>=ship.cargo)
 if(!docks.length||!cranes.length||!vehicles.length||!drivers.length||!warehouses.length)
  return {shipId:ship.id,shipName:ship.name,error:'No complete feasible resource combination is currently available. Check dock, crane, vehicle, driver and warehouse constraints.'}
 const candidates=[]
 for(const dock of docks)for(const crane of cranes)for(const vehicle of vehicles)for(const driver of drivers)for(const warehouse of warehouses){
  const availability=100
  const health=(crane.health+vehicle.health)/2
  const distance=scoreDistance(dock.id==='D-02'?100:dock.id==='D-04'?200:300)
  const fuel=vehicle.fuel
  const priority=ship.priority==='high'?100:ship.priority==='medium'?80:60
  const total=Math.round(.30*availability+.25*health+.20*distance+.15*fuel+.10*priority)
  candidates.push({score:total,dock,crane,vehicle,driver,warehouse})
 }
 candidates.sort((a,b)=>b.score-a.score)
 const best=candidates[0]
 const result={allocationId:`AL-${Date.now()}`,shipId:ship.id,shipName:ship.name,score:best.score,approved:false,resources:{Dock:best.dock.id,Crane:best.crane.id,Vehicle:best.vehicle.id,Driver:best.driver.id,Warehouse:best.warehouse.id,Dispatch:ship.priority==='high'?'Rail priority slot':'Next available slot'},reasons:[`${best.dock.id} is vacant and eligible for berth planning.`,`${best.crane.id} is available with ${best.crane.health}% equipment health.`,`${best.vehicle.id} has ${best.vehicle.fuel}% fuel and acceptable vehicle health.`,`${best.driver.name} is currently available.`,`${best.warehouse.id} has sufficient capacity for the vessel's ${ship.cargo} TEU cargo assumption.`]}
 state.allocations.push(result)
 return result
}
