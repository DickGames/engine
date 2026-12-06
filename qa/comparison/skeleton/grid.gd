extends Node3D
var players = []
var browser

func _ready():
 browser = JavaScriptBridge.get_interface("window")
 var n = int(JavaScriptBridge.eval("Number(new URLSearchParams(location.search).get('n'))",true))
 var cols = int(ceil(sqrt(n*1.6))) if n>1 else 1
 var rows = int(ceil(float(n)/cols))
 var camera = Camera3D.new()
 camera.fov = 50
 camera.position.z = max(rows*2.5,cols*2.0*9/16)/(2*tan(deg_to_rad(25.0)))
 add_child(camera)
 var light = DirectionalLight3D.new()
 light.rotation_degrees = Vector3(-35,25,0)
 add_child(light)
 var doc = GLTFDocument.new()
 var state = GLTFState.new()
 if doc.append_from_buffer(FileAccess.get_file_as_bytes("res://actor.bin"),"",state)!=OK:
  return
 var source = doc.generate_scene(state)
 for part in source.find_children("*","MeshInstance3D",true,false):
  var paint=StandardMaterial3D.new()
  paint.vertex_color_use_as_albedo=true
  part.material_override=paint
 for i in range(n):
  var actor = source.duplicate()
  actor.position = Vector3((i%cols-(cols-1)*0.5)*2.0,((rows-1)*0.5-floor(float(i)/cols))*2.5-1,0)
  add_child(actor)
  var player = actor.find_children("*","AnimationPlayer",true,false)[0]
  player.play("Wave")
  player.pause()
  players.append(player)
 source.free()
 JavaScriptBridge.eval("window.frame=-1;window.draw=t=>{window.phase=t;window.frame++};window.done=-1",true)
 browser.actors = players.size()

func _process(_delta):
 if browser.frame==browser.done:
  return
 var t=float(browser.phase)
 for player in players:
  player.seek(t,true)
 browser.done=browser.frame
