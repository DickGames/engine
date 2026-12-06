// egui supplies premultiplied gamma-space vertices and atlas updates.
// A transparent, event-driven surface keeps text independent of scene resolution.
export function overlayRenderer(canvas, Surface, invalidate, fail) {
  const gl = canvas.getContext('webgl2', {alpha:true,premultipliedAlpha:true,depth:false,antialias:false})
  if (!gl) throw Error('Overlay needs WebGL2')
  const surface = new Surface(), program = gl.createProgram()
  function shader(type,source) {
    const s=gl.createShader(type)
    gl.shaderSource(s,'#version 300 es\n'+source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
    gl.attachShader(program,s)
    gl.deleteShader(s)
  }
  shader(gl.VERTEX_SHADER,`
    layout(location=0) in vec2 point;
    layout(location=1) in vec2 uv;
    layout(location=2) in vec4 tint;
    uniform vec2 size;
    out vec2 coord; out vec4 color;
    void main(){coord=uv;color=tint;gl_Position=vec4(point/size*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);}`)
  shader(gl.FRAGMENT_SHADER,`
    precision highp float;
    in vec2 coord; in vec4 color; uniform sampler2D image; out vec4 pixel;
    void main(){pixel=texture(image,coord)*color;}`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  const size=gl.getUniformLocation(program,'size')
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer())
  for(let i=0;i<3;i++){
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i,i===2?4:2,gl.FLOAT,false,32,i*8)
  }
  const textures=[],icons=new Map()
  function allocate(){
    const texture=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,texture)
    for(const axis of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,axis,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    return textures.push(texture)-1
  }
  allocate()
  function atlas(x,y,w,h,full,bytes){
    gl.bindTexture(gl.TEXTURE_2D,textures[0])
    if(full)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
    else gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
  }
  let scale=1
  function mesh(id,vertices,indices,clip){
    const [l,t,r,b]=Array.from(clip,v=>Math.round(v*scale))
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(l,canvas.height-b,Math.max(0,r-l),Math.max(0,b-t))
    gl.bindTexture(gl.TEXTURE_2D,textures[id])
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STREAM_DRAW)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STREAM_DRAW)
    gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_INT,0)
  }
  return {
    font(name,bytes){surface.font(name,bytes)},
    icon(svg){
      if(!svg)return 0
      const key=svg.outerHTML
      if(icons.has(key))return icons.get(key)
      const id=allocate(),node=svg.cloneNode(true),image=new Image()
      icons.set(key,id)
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4))
      node.setAttribute('width','128')
      node.setAttribute('height','128')
      node.setAttribute('color','white')
      image.onload=()=>{
        gl.bindTexture(gl.TEXTURE_2D,textures[id])
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true)
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image)
        gl.generateMipmap(gl.TEXTURE_2D)
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false)
        invalidate()
      }
      image.onerror=()=>fail(Error('Invalid overlay icon'))
      image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(node))
      return id
    },
    draw(frame,w,h,dpr){
      const x=Math.round(w*dpr),y=Math.round(h*dpr)
      if(canvas.width!==x)canvas.width=x
      if(canvas.height!==y)canvas.height=y
      gl.viewport(0,0,x,y)
      gl.uniform2f(size,w,h)
      scale=dpr
      gl.disable(gl.SCISSOR_TEST)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return JSON.parse(surface.draw(JSON.stringify(frame),dpr,atlas,mesh))
    },
    dispose(){surface.free();gl.getExtension('WEBGL_lose_context')?.loseContext()}
  }
}
