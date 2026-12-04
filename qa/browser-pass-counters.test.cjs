const test=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const install=require('./browser-pass-counters.cjs')
test('isolated GL counters preserve calls and count partial typed uploads',()=>{
  class GL{
    drawElements(){return 42}
    bufferSubData(){}
  }
  const context={WebGL2RenderingContext:GL}
  context.window=context
  vm.runInNewContext('('+install+')()',context)
  const gl=new GL()
  assert.equal(gl.drawElements(),42)
  gl.bufferSubData(0,0,new Float32Array(10),1,3)
  assert.equal(context.measure.draws,1)
  assert.equal(context.measure.bytes,12)
})
