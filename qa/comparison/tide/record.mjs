export function attachRecorder(frame,list,draw){
    // Only present in separate profiling builds. Record once, then replay
    // identical packed commands without pathfinding or scene composition.
    window.record=m=>{
      const recording=Array.from({length:60},(_,i)=>{
        const n=frame(i*8,m)
        return list.slice(0,3*n)
      })
      return i=>{const commands=recording[i%recording.length];draw(commands,commands.length/3)}
    }
}
