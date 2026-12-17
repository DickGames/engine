export async function model(board,cost){
  const bytes=Uint8Array.from(atob(WASM),c=>c.charCodeAt(0))
  const {instance:{exports:e}}=await WebAssembly.instantiate(bytes)
  // No allocator or memory.grow in these two kernels. All views are fixed.
  const view=(p,n)=>new Uint8Array(e.memory.buffer,p,n)
  view(e.terrain(),64).set(cost)
  view(e.board(),64).set(board)
  const out=view(e.solve(0,0),129), path=view(e.path(),129)
  const list=new Int32Array(e.memory.buffer,e.commands(),6200*3)
  function solve(a,b){
    e.solve(a,b)
    path.set(out)
    return path
  }
  return {solve,path,list,compose:e.compose}
}
