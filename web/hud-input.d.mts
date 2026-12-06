export function standardPad(dead?:number):(pads:ArrayLike<Gamepad|null>)=>{connected:boolean,move:number[],look:number[],pressed:number[]}
export function nearestTarget<T extends {id:string|number,distance:number}>(candidates:Iterable<T>,current?:T['id'],margin?:number):T|null
