export function runSimulation(state,scenario){
 if(scenario==='crane-breakdown'){
  const crane=state.cranes.find(c=>c.status==='available')
  if(!crane)return {title:'No available crane to simulate',summary:'All cranes are already assigned or unavailable.',recommendation:'Review maintenance and crane roster before running this scenario.',impact:[]}
  crane.status='maintenance'
  const alternatives=state.cranes.filter(c=>c.id!==crane.id&&c.status==='available'&&c.health>=70)
  return {title:`${crane.id} breakdown simulated`,summary:`${crane.id} has been marked unavailable and excluded from new recommendations.`,recommendation:alternatives.length?`Consider ${alternatives[0].id} as a replacement, subject to dock compatibility and operator approval.`:'No immediately available replacement crane. Review berth sequence and maintenance priority.',impact:[{label:'Affected asset',value:crane.id},{label:'New status',value:'Maintenance'},{label:'Eligible alternatives',value:String(alternatives.length)}]}
 }
 if(scenario==='ship-delay'){
  const ship=state.ships.find(s=>s.status==='approaching')
  if(!ship)return {title:'No approaching ship found',summary:'There is no approaching vessel in the current demo schedule.',recommendation:'Add an approaching vessel and run the scenario again.',impact:[]}
  ship.eta+=' (+30 min)'
  return {title:`${ship.name} delay simulated`,summary:'A 30-minute ETA delay has been applied to the selected approaching vessel in the demo schedule.',recommendation:'Recalculate berth sequence, check downstream vessel conflicts and notify yard/dispatch teams of the revised plan.',impact:[{label:'Affected vessel',value:ship.name},{label:'ETA impact',value:'+30 minutes'},{label:'Next action',value:'Recalculate berth plan'}]}
 }
 return {title:'Unknown scenario',summary:'Select a supported scenario.',recommendation:'Choose crane breakdown or ship arrival delay.',impact:[]}
}
