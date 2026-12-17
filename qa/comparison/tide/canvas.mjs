export function renderer(parent,atlas){
  const canvas=document.createElement('canvas')
  canvas.width=960
  canvas.height=640
  parent.append(canvas)
  const ctx=canvas.getContext('2d')
  ctx.imageSmoothingEnabled=false
  function draw(list,count){
    ctx.clearRect(0,0,960,640)
    for(let i=0;i<3*count;i+=3){
      const f=list[i]
      if(f>=16)ctx.drawImage(atlas,(f%8)*112+48,332,16,16,list[i+1],list[i+2],16,16)
      else ctx.drawImage(atlas,(f%8)*112,(f>>3)*128,112,128,list[i+1],list[i+2],112,128)
    }
  }
  return {canvas,draw}
}
