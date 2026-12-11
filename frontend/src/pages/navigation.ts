import {Activity,Anchor,BarChart3,Container,LayoutDashboard,Route,Settings,Ship,Truck,Warehouse as WarehouseIcon,Zap} from 'lucide-react'
export const nav=[
 {label:'Command Center',path:'/',icon:LayoutDashboard,group:'OPERATIONS'},
 {label:'Ship Management',path:'/ships',icon:Ship},{label:'Dock Management',path:'/docks',icon:Anchor},
 {label:'Smart Allocation',path:'/allocation',icon:Zap,badge:'AI'},{label:'Fleet & Drivers',path:'/fleet',icon:Truck},
 {label:'Container Tracking',path:'/containers',icon:Container},{label:'Warehouse & Yard',path:'/warehouse',icon:WarehouseIcon},
 {label:'Dispatch Management',path:'/dispatch',icon:Route},{label:'What-if Simulation',path:'/simulation',icon:Activity},
 {label:'Analytics & Reports',path:'/analytics',icon:BarChart3},{label:'AI Insights',path:'/insights',icon:Activity},
 {label:'Settings',path:'/settings',icon:Settings,group:'SYSTEM'}
]
