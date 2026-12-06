export function fanOffsets(count:number,radius:number,start?:number,end?:number):[number,number][]
export function bindActionFan(trigger:HTMLButtonElement,panel:HTMLElement,options:{radius:number,start?:number,end?:number,beforeOpen?():void,externalLayout?():boolean}):{open(keyboard?:boolean):void,close(focus?:boolean):void,destroy():void}
