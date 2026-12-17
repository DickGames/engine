export const SNAPSHOT_VERSION: 1
export const CUSTODY_ERROR_CODES: Readonly<Record<string,string>>
export class CustodyError extends Error {code:string; constructor(code:string,message:string)}
export type Holder = {kind:'ground',locationId:string}|{kind:'hand',actorId:string,hand:string}|{kind:'bag',bagId:string}
type Capacity = {maxWeight:number|null,maxSlots:number|null}
type Place = Capacity & {id:string}
type Actor = {id:string,locationId:string|null,hands:Record<string,Capacity>}
type Item = {instanceId:string,defId:string,holder:Holder,quantity:number,maxStack:number,unitWeight:number,bag:Capacity|null,ownerId:string|null,revision:number,meta:unknown}
type Reservation = {token:string,itemId:string,actorId:string,itemRevision:number,createdAtRevision:number}
type Snapshot = {version:1,revision:number,nextItemSeq:number,nextReservationSeq:number,locations:Place[],actors:Actor[],items:Item[],reservations:Reservation[],processedRequests:string[]}
type Guard = {requestId?:string,expectedWorldRevision?:number}
type Check = Guard & {actorId:string,itemId:string,expectedOwnerId?:string|null,expectedRevision?:number}
type Move = Check & {quantity?:number,reservationToken?:string,splitInstanceId?:string,mergeIntoId?:string,expectedTargetRevision?:number}
type Result<T = unknown> = ({ok:true,revision:number} & T) | {ok:false,code:string,message:string}
type Receipt = Result<{item:Item,sourceItem:Item|null,split:boolean,merged:boolean}>
export function createCustody(snapshot?:Snapshot): {
 registerLocation(input:Guard & {id:string} & Partial<Capacity>):Result<{location:Place}>
 registerActor(input:Guard & {id:string,locationId?:string|null,hands?:string[]|Record<string,Partial<Capacity>>}):Result<{actor:Actor}>
 setActorLocation(input:Guard & {actorId:string,locationId:string|null}):Result<{actor:Actor}>
 spawnItem(input:Guard & Pick<Item,'defId'|'holder'> & Partial<Omit<Item,'revision'|'bag'>> & {bag?:Partial<Capacity>}):Result<{item:Item}>
 reserve(input:Check):Result<{reservation:Reservation}>
 releaseReservation(input:Guard & {actorId:string,token:string}):Result<{releasedToken:string,itemId:string}>
 transfer(input:Move & {to:Holder,newOwnerId?:string|null}):Receipt
 pickup(input:Move & {hand:string,locationId?:string}):Receipt
 drop(input:Move & {locationId?:string,releaseOwnership?:boolean}):Receipt
 splitStack(input:Move & {quantity:number}):Receipt
 mergeStacks(input:Omit<Move,'itemId'|'expectedRevision'> & {sourceId:string,targetId:string,expectedSourceRevision?:number}):Receipt
 snapshot():Snapshot
 restore(raw:unknown):Result
 getRevision():number
 getLocation(id:string):Place|null
 getActor(id:string):Actor|null
 getItem(id:string):Item|null
 getReservation(token:string):Reservation|null
 listItems(holder?:Holder):Item[]
 getContentsWeight(holder:Holder):number|null
 getItemTotalWeight(id:string):number|null
}
