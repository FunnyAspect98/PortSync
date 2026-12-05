export const state={ships:[],docks:[],cranes:[],vehicles:[],drivers:[],containers:[],warehouses:[],dispatches:[],alerts:[],allocations:[]}
export function seed(){
 Object.assign(state,{
 ships:[
  {id:'SHIP-001',name:'MV Ocean Star',eta:'10:30',cargo:500,priority:'high',status:'approaching',dock:null},
  {id:'SHIP-002',name:'Sea Falcon',eta:'11:00',cargo:320,priority:'medium',status:'berthed',dock:'D-01'},
  {id:'SHIP-003',name:'Blue Horizon',eta:'11:20',cargo:650,priority:'high',status:'approaching',dock:null},
  {id:'SHIP-004',name:'Eastern Pearl',eta:'12:15',cargo:280,priority:'low',status:'berthed',dock:'D-03'}
 ],
 docks:[
  {id:'D-01',status:'occupied',length:320,draft:14,ship:'Sea Falcon',crane:'CR-01'},
  {id:'D-02',status:'available',length:350,draft:15,ship:null,crane:null},
  {id:'D-03',status:'occupied',length:300,draft:13,ship:'Eastern Pearl',crane:'CR-03'},
  {id:'D-04',status:'available',length:380,draft:16,ship:null,crane:null}
 ],
 cranes:[
  {id:'CR-01',dock:'D-01',type:'STS',health:95,status:'busy'},
  {id:'CR-02',dock:'D-02',type:'STS',health:60,status:'maintenance'},
  {id:'CR-03',dock:'D-03',type:'STS',health:91,status:'busy'},
  {id:'CR-04',dock:'D-04',type:'RTG',health:88,status:'available'},
  {id:'CR-05',dock:'D-04',type:'STS',health:97,status:'available'}
 ],
 vehicles:[
  {id:'TR-08',type:'Terminal tractor',fuel:85,health:94,driver:'DR-05',status:'available'},
  {id:'TR-12',type:'Container truck',fuel:72,health:88,driver:'DR-02',status:'available'},
  {id:'TR-14',type:'Terminal tractor',fuel:35,health:91,driver:'DR-07',status:'available'},
  {id:'TR-18',type:'Container truck',fuel:90,health:76,driver:'DR-03',status:'busy'}
 ],
 drivers:[
  {id:'DR-02',name:'Aarav Mehta',qualification:'Heavy vehicle',status:'available'},
  {id:'DR-03',name:'Ishita Rao',qualification:'Yard tractor',status:'busy'},
  {id:'DR-05',name:'Kabir Shah',qualification:'Heavy vehicle',status:'available'},
  {id:'DR-07',name:'Mira Nair',qualification:'Yard tractor',status:'available'}
 ],
 containers:[
  {id:'CONT-1024',booking:'BK-7781',destination:'Mumbai ICD',yard:'A-02',status:'waiting queue'},
  {id:'CONT-1025',booking:'BK-7782',destination:'Pune',yard:'B-04',status:'allocated'},
  {id:'CONT-1026',booking:'BK-7783',destination:'Delhi ICD',yard:'C-01',status:'in transit'},
  {id:'CONT-1027',booking:'BK-7784',destination:'Nhava Sheva',yard:'A-07',status:'loading slot'},
  {id:'CONT-1028',booking:'BK-7785',destination:'Ahmedabad',yard:'B-03',status:'delivered'},
  {id:'CONT-1029',booking:'BK-7786',destination:'Nagpur',yard:'C-06',status:'waiting queue'},
  {id:'CONT-1030',booking:'BK-7787',destination:'Indore',yard:'A-09',status:'allocated'},
  {id:'CONT-1031',booking:'BK-7788',destination:'Jaipur',yard:'B-08',status:'delivered'},
  {id:'CONT-1032',booking:'BK-7789',destination:'Surat',yard:'C-03',status:'in transit'}
 ],
 warehouses:[
  {id:'W-01',name:'Central Container Yard',zone:'North yard',capacity:5000,used:3800,occupancy:76},
  {id:'W-02',name:'Export Warehouse',zone:'East zone',capacity:3000,used:2760,occupancy:92},
  {id:'W-03',name:'General Cargo Store',zone:'South zone',capacity:4200,used:2100,occupancy:50}
 ],
 dispatches:[
  {id:'DSP-201',mode:'Rail',destination:'Mumbai ICD',containers:42,departure:'14:30',status:'scheduled'},
  {id:'DSP-202',mode:'Road',destination:'Pune Logistics Hub',containers:18,departure:'15:00',status:'loading'},
  {id:'DSP-203',mode:'Rail',destination:'Delhi ICD',containers:36,departure:'16:15',status:'scheduled'}
 ],
 alerts:[
  {id:'ALT-01',title:'Warehouse W-02 nearing capacity',message:'Occupancy has reached 92%. Review inbound storage assignments.',severity:'warning',time:'8 min ago'},
  {id:'ALT-02',title:'Crane CR-02 maintenance',message:'Equipment unavailable. Exclude from new allocations.',severity:'critical',time:'22 min ago'},
  {id:'ALT-03',title:'Vessel arrival approaching',message:'MV Ocean Star expected at 10:30. Berth planning required.',severity:'info',time:'35 min ago'}
 ],
 allocations:[]
 })
}
