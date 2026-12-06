extends Node3D

var camera := Camera3D.new()
var frames: Array
var index := 0
var announced := false
var browser
var player: AnimationPlayer
var phase := 0.0
var opening := false
var finished := false

func vector(a):
	return Vector3(a[0], a[1], a[2])

func pose(i):
	var frame = frames[i]
	camera.position = vector(frame.eye)
	if player:
		var near_door = abs(camera.position.z) <= 4.0
		if near_door != opening:
			opening = near_door
			browser.doorTrace = str(browser.doorTrace) + str(i) + ","
		phase = clamp(phase + (0.1 if opening else -0.1), 0.0, 1.0)
		player.seek(phase, true)
		if abs(camera.position.z) < 0.5:
			assert(phase > 0.99)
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
	if FileAccess.file_exists("res://door.bin"):
		var doc = GLTFDocument.new()
		var state = GLTFState.new()
		var err = doc.append_from_buffer(FileAccess.get_file_as_bytes("res://door.bin"), "", state)
		assert(err == OK)
		var door = doc.generate_scene(state)
		add_child(door)
		# Runtime glTF import can leave vertex colors disabled on the material.
		for part in door.find_children("*","MeshInstance3D",true,false):
			var paint := StandardMaterial3D.new()
			paint.vertex_color_use_as_albedo = true
			part.material_override = paint
		player = door.find_children("*","AnimationPlayer",true,false)[0]
		player.play("Slide")
		player.pause()
		browser.doorTrace = ""
	pose(0)

func _process(_delta):
	if finished:
		if browser.probeRequested:
			camera.position = vector(frames[40].eye)
			camera.look_at(vector(frames[40].target))
			player.seek(float(browser.probeTime), true)
			browser.probeRequested = false
		return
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
			finished = true
			if player:
				JavaScriptBridge.eval("window.probeDoor=t=>{window.probeTime=t;window.probeRequested=true}",true)
			else:
				set_process(false)
