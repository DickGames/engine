extends Node3D

var camera := Camera3D.new()
var frames: Array
var index := 0
var announced := false
var browser

func vector(a):
	return Vector3(a[0], a[1], a[2])

func pose(i):
	var frame = frames[i]
	camera.position = vector(frame.eye)
	camera.look_at(vector(frame.target))

func _ready():
	browser = JavaScriptBridge.get_interface("window")
	var data = JSON.parse_string(FileAccess.get_file_as_string("res://district.json"))
	frames = data.cameras
	var cube := BoxMesh.new()
	var materials = {}
	for item in data.entities:
		var node := MeshInstance3D.new()
		node.mesh = cube
		var c = item.color
		var key = str(c)
		if not materials.has(key):
			var mat := StandardMaterial3D.new()
			mat.albedo_color = Color(c[0],c[1],c[2])
			materials[key] = mat
		node.material_override = materials[key]
		node.position = vector(item.position)
		node.scale = vector(item.scale)
		add_child(node)
	var light := DirectionalLight3D.new()
	light.rotation_degrees = Vector3(-45,35,0)
	add_child(light)
	camera.fov = 50
	add_child(camera)
	pose(0)

func _process(_delta):
	if not announced:
		announced = true
		JavaScriptBridge.eval("""
		window.backend='godot-webgl2';
		window.times=[];
		requestAnimationFrame(()=>{
		  window.ready=performance.now();
		  addEventListener('keydown',()=>window.input=performance.now(),{once:true});
		});
		""", true)
	elif browser.input:
		index += 1
		if index < frames.size():
			JavaScriptBridge.eval("window.times.push(performance.now())", true)
			pose(index)
		else:
			JavaScriptBridge.eval("window.result={input:window.input,times:window.times,end:performance.now()}",true)
			set_process(false)
