import mongoose from 'mongoose'
const {Schema,model}=mongoose
const options={timestamps:true}
const Ship=model('Ship',new Schema({shipId:{type:String,unique:true},name:String,eta:Date,cargo:Number,priority:{type:String,enum:['low','medium','high']},status:String,dockId:String},options))
const Dock=model('Dock',new Schema({dockId:{type:String,unique:true},status:String,length:Number,maxDraft:Number,shipId:String},options))
const Crane=model('Crane',new Schema({craneId:{type:String,unique:true},dockId:String,type:String,health:Number,status:String,maintenanceDue:Date},options))
const Vehicle=model('Vehicle',new Schema({vehicleId:{type:String,unique:true},type:String,fuel:Number,health:Number,status:String,driverId:String},options))
const Driver=model('Driver',new Schema({driverId:{type:String,unique:true},name:String,qualification:String,status:String},options))
const Container=model('Container',new Schema({containerId:{type:String,unique:true},booking:String,destination:String,yard:String,status:String,history:[{status:String,at:Date}]},options))
const Warehouse=model('Warehouse',new Schema({warehouseId:{type:String,unique:true},name:String,capacity:Number,used:Number,zone:String},options))
const Allocation=model('Allocation',new Schema({shipId:String,resources:Schema.Types.Mixed,score:Number,status:String,reasons:[String]},options))
export {Ship,Dock,Crane,Vehicle,Driver,Container,Warehouse,Allocation}
