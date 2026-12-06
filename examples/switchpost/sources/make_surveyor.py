"""Original articulated observatory uniform; rebuild with Python's standard library."""
import argparse
import json
import math
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("--portrait", type=Path, help="Write an unmasked lighting test variant here")
portrait = parser.parse_args().portrait
nodes = [{"name": "Surveyor", "mesh": 0, "skin": 0}]
bones, origins, joints = {}, {}, []
positions, normals, colors, joint_ids, weights, indices = [], [], [], [], [], []
blob, views, accessors, clips = bytearray(), [], [], []

def bone(name, parent, xyz):
    index = len(nodes)
    bones[name] = index
    nodes.append({"name":name,"translation":xyz})
    joints.append(index)
    origin = origins[parent] if parent else (0,0,0)
    origins[name] = tuple(a+b for a,b in zip(origin,xyz))
    if parent: nodes[bones[parent]].setdefault("children",[]).append(index)

bone("hips", None, [0,.59,0])
bone("chest","hips",[0,.10,0])
bone("head","chest",[0,.39,.015])
for side, sign in [("L",-1),("R",1)]:
    bone("upperArm"+side,"chest",[sign*.23,.25,0])
    bone("forearm"+side,"upperArm"+side,[sign*.025,-.20,0])
    bone("thigh"+side,"hips",[sign*.115,-.02,0])
    bone("shin"+side,"thigh"+side,[0,-.25,0])

def face(name, vertices, rgb):
    a,b,c = vertices[:3]
    u=[b[k]-a[k] for k in range(3)]; v=[c[k]-a[k] for k in range(3)]
    cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]
    length=math.sqrt(sum(t*t for t in cross))
    start=len(positions)
    for p in vertices:
        positions.append([p[i]+origins[name][i] for i in range(3)])
        normals.append([t/length for t in cross]);colors.append([*rgb,1])
        joint_ids.append([bones[name]-1,0,0,0]);weights.append([1,0,0,0])
    for n in range(1,len(vertices)-1):indices.extend([start,start+n,start+n+1])

def solid(name, center, rings, rgb, sides=8):
    cx,cy,cz=center
    def ring(y,rx,rz):
        return [(cx+rx*math.cos(2*math.pi*j/sides+math.pi/8),cy+y,cz+rz*math.sin(2*math.pi*j/sides+math.pi/8)) for j in range(sides)]
    rows=[ring(*r) for r in rings]
    face(name,rows[0],rgb);face(name,rows[-1][::-1],rgb)
    for low,high in zip(rows,rows[1:]):
        for j in range(sides):
            k=(j+1)%sides
            face(name,[low[j],high[j],high[k],low[k]],rgb)

def capsule(name,center,h,x,z,color):
    solid(name,center,[(-h/2,.72*x,.72*z),(-h*.31,x,z),(h*.31,x,z),(h/2,.72*x,.72*z)],color)

uniform=(.76,.75,.65); trim=(.96,.67,.24); rubber=(.045,.075,.105); lens=(.036,.14,.19)
capsule("hips",(0,0,0),.16,.22,.145,rubber)
solid("chest",(0,0,0),[(-.05,.19,.14),(.025,.235,.18),(.27,.25,.17),(.33,.16,.12)],uniform)
capsule("chest",(0,.13,-.15),.28,.15,.09,rubber)
capsule("chest",(0,.19,.161),.06,.10,.026,trim)
if portrait:
    # Use the same head joint and Walk clip. Flat cheek facets provide
    # repeatable world normals for comparing light from opposite sides.
    skin=(.62,.29,.16); hair=(.055,.023,.018)
    solid("head",(0,0,0),[(-.086,.061,.09),(-.044,.119,.126),(.05,.152,.144),
        (.15,.149,.141),(.205,.103,.108)],skin,16)
    solid("head",(0,0,-.018),[(.144,.158,.161),(.183,.17,.167),
        (.226,.135,.133),(.255,.065,.072)],hair,16)
    capsule("head",(0,.016,.144),.055,.019,.023,(.56,.235,.13))
    capsule("head",(0,-.026,.132),.009,.037,.006,(.23,.052,.042))
    for sign in (-1,1):
        capsule("head",(sign*.145,.036,0),.064,.022,.023,skin)
        capsule("head",(sign*.056,.063,.134),.034,.019,.012,hair)
        capsule("head",(sign*.056-.004,.07,.145),.007,.004,.003,(1.,.92,.8))
        capsule("head",(sign*.056,.102,.133),.012,.033,.009,hair)
else:
    capsule("head",(0,.072,0),.31,.212,.197,uniform)
    capsule("head",(0,.05,.145),.135,.169,.088,lens)
    capsule("head",(-.068,.059,.219),.026,.043,.014,(.85,1.,1.))
    capsule("head",(.069,.059,.219),.026,.043,.014,(.85,1.,1.))
    solid("head",(0,.19,0),[(-.019,.222,.216),(.01,.222,.216),(.033,.191,.186)],trim)
for s in ("L","R"):
    capsule("upperArm"+s,(0,-.07,0),.236,.094,.09,uniform)
    capsule("forearm"+s,(0,-.077,0),.20,.084,.08,trim)
    capsule("forearm"+s,(0,-.17,.012),.10,.074,.066,rubber)
    capsule("thigh"+s,(0,-.105,0),.24,.103,.10,uniform)
    capsule("shin"+s,(0,-.095,0),.215,.092,.088,rubber)
    capsule("shin"+s,(0,-.235,.045),.13,.11,.147,trim)

def accessor(rows, component, kind, bounds=False, target=None):
    formats={5126:"f",5123:"H"}; widths={"SCALAR":1,"VEC3":3,"VEC4":4,"MAT4":16}
    while len(blob)%4: blob.append(0)
    start=len(blob); width=widths[kind]
    pack=struct.Struct("<"+formats[component]*width)
    for row in rows:blob.extend(pack.pack(*row))
    view={"buffer":0,"byteOffset":start,"byteLength":len(blob)-start}
    if target:view["target"]=target
    views.append(view)
    item={"bufferView":len(views)-1,"componentType":component,"count":len(rows),"type":kind}
    if bounds:
        item.update(min=[min(r[i] for r in rows) for i in range(width)],max=[max(r[i] for r in rows) for i in range(width)])
    accessors.append(item);return len(accessors)-1

attrs={}
for key,data,component,kind in [("POSITION",positions,5126,"VEC3"),("NORMAL",normals,5126,"VEC3"),("COLOR_0",colors,5126,"VEC4"),("JOINTS_0",joint_ids,5123,"VEC4"),("WEIGHTS_0",weights,5126,"VEC4")]:
    attrs[key]=accessor(data,component,kind,key=="POSITION",34962)
index_acc=accessor([[i] for i in indices],5123,"SCALAR",target=34963)
inverse=[]
for x,y,z in origins.values(): inverse.append([1,0,0,0,0,1,0,0,0,0,1,0,-x,-y,-z,1])
bind=accessor(inverse,5126,"MAT4")

def quat(axis,angle):
    rad=angle*math.pi/360
    return [*(a*math.sin(rad) for a in axis),math.cos(rad)]

def animation(name,duration,tracks):
    time=accessor([[duration*t/4] for t in range(5)],5126,"SCALAR",True)
    channels=[];samples=[]
    for joint,axis,angles in tracks:
        out=accessor([quat(axis,a) for a in angles],5126,"VEC4")
        samples.append({"input":time,"output":out,"interpolation":"LINEAR"})
        channels.append({"sampler":len(samples)-1,"target":{"node":bones[joint],"path":"rotation"}})
    clips.append({"name":name,"samplers":samples,"channels":channels})

animation("Idle",2.0,[("chest",[0,0,1],[0,2,0,-2,0]),("head",[0,1,0],[-7,0,7,0,-7])])
walk=[]
for s,sign in [("L",1),("R",-1)]:
    for joint,amp in [("upperArm",-28),("forearm",-10),("thigh",31),("shin",-19)]:
        walk.append((joint+s,[1,0,0],[sign*amp,0,-sign*amp,0,sign*amp]))
walk.append(("chest",[0,1,0],[-6,0,6,0,-6]));animation("Walk",.68,walk)
animation("Wave",1.1,[("upperArmR",[0,0,1],[105,131,124,131,105]),("forearmR",[0,0,1],[20,45,12,45,20]),("head",[0,1,0],[0,7,0,-3,0])])
# Both legs tuck during flight, then flex briefly as weight returns to the feet.
for name, duration, thigh, shin, arm in [
    ("Takeoff", .42, [5, 18, 27, 20, 15], [0, -15, -38, -32, -25], [5, -16, -35, -30, -24]),
    ("Fall", .4, [15, 14, 12, 8, 4], [-25, -20, -14, -9, -4], [-24, -20, -13, -8, -5]),
    ("Land", .14, [4, 16, 23, 12, 0], [-4, -30, -40, -18, 0], [-5, -16, -25, -12, 0]),
]:
    tracks = [(joint+side, [1,0,0], angles) for side in ("L", "R")
              for joint, angles in (("thigh", thigh), ("shin", shin), ("upperArm", arm))]
    animation(name, duration, tracks)
doc={"asset":{"version":"2.0","generator":"Observatory Watch asset generator"},"scene":0,"scenes":[{"nodes":[0,bones["hips"]]}],"nodes":nodes,
     "meshes":[{"primitives":[{"attributes":attrs,"indices":index_acc,"material":0}]}],"skins":[{"joints":joints,"inverseBindMatrices":bind,"skeleton":bones["hips"]}],
     "materials":[{"name":"Field uniform","pbrMetallicRoughness":{"metallicFactor":.10,"roughnessFactor":.69}}],
     "animations":clips,"accessors":accessors,"bufferViews":views,"buffers":[{"byteLength":len(blob)}]}
header=json.dumps(doc,separators=(",",":")).encode(); header+=b" "*(-len(header)%4)
blob.extend(b"\0"*(-len(blob)%4))
(portrait or ROOT/"assets/surveyor.glb").write_bytes(struct.pack("<4sII",b"glTF",2,28+len(header)+len(blob))+struct.pack("<I4s",len(header),b"JSON")+header+struct.pack("<I4s",len(blob),b"BIN\0")+blob)
