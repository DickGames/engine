import test from 'node:test'
import assert from 'node:assert/strict'
import preview from './static-preview.cjs'

function fixture(update = () => {}) {
  const bin = Buffer.alloc(44)
  bin.writeFloatLE(1,16)
  bin.writeFloatLE(1,32)
  bin.set([0,1,2],40)
  const attrs = {POSITION:1}
  const doc = {
    asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1,2]}],
    nodes:[{name:'far',mesh:0},{name:'near',mesh:1},{name:'near',mesh:1,translation:[5,0,0]}],
    meshes:[{primitives:[{attributes:attrs,material:0}]},{primitives:[{attributes:attrs,indices:2,material:1}]}],
    materials:[{name:'unused'},{name:'stone'}],
    accessors:[{bufferView:0,type:'SCALAR',count:1,componentType:5125},
      {bufferView:1,type:'VEC3',count:3,componentType:5126,min:[0,0,0],max:[1,1,0]},
      {bufferView:2,type:'SCALAR',count:3,componentType:5121}],
    bufferViews:[{buffer:0,byteLength:4},{buffer:0,byteOffset:4,byteLength:36},{buffer:0,byteOffset:40,byteLength:3}],
    buffers:[{byteLength:bin.length}]
  }
  update(doc)
  const json = Buffer.from(JSON.stringify(doc))
  const length = Math.ceil(json.length/4)*4
  const head = Buffer.alloc(length+28,32)
  ;[0x46546c67,2,head.length+bin.length,length,0x4e4f534a].forEach((n,i)=>head.writeUInt32LE(n,4*i))
  json.copy(head,20)
  head.writeUInt32LE(bin.length,20+length)
  head.writeUInt32LE(0x004e4942,24+length)
  return Buffer.concat([head,bin])
}

test('preview keeps shared meshes, transforms, exact bytes and aligned remapped references', () => {
  const source = fixture()
  const result = preview(source,n=>n.name==='near')
  assert.deepEqual(result,preview(source,n=>n.name==='near'))
  assert.equal(result.readUInt32LE(8),result.length)
  const end = 20+result.readUInt32LE(12)
  const doc = JSON.parse(result.subarray(20,end))
  assert.deepEqual(doc.scenes[0].nodes,[0,1])
  assert.deepEqual(doc.nodes.map(n=>n.mesh),[0,0])
  assert.deepEqual(doc.nodes[1].translation,[5,0,0])
  assert.deepEqual(doc.meshes,[{primitives:[{attributes:{POSITION:0},indices:1,material:0}]}])
  assert.deepEqual(doc.materials,[{name:'stone'}])
  assert.deepEqual(doc.accessors.map(a=>a.bufferView),[0,1])
  assert.deepEqual(doc.bufferViews.map(v=>v.byteOffset),[0,36])
  assert.equal(doc.buffers[0].byteLength,40)
  assert.equal(result.readUInt32LE(end),40)
  assert.deepEqual(result.subarray(end+8),source.subarray(-40))
})

test('empty, truncated and unsupported scenes fail before publication', () => {
  assert.throws(()=>preview(fixture(),()=>false))
  assert.throws(()=>preview(fixture().subarray(0,-1),()=>true))
  for (const edit of [
    d=>d.nodes[0].children=[1], d=>d.textures=[{}],
    d=>d.accessors[1].sparse={}, d=>d.bufferViews[1].byteLength=999,
  ]) assert.throws(()=>preview(fixture(edit),()=>true))
})
