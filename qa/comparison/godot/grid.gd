extends Node3D

var camera := Camera3D.new()
var ticks := 0

func _ready():
    var side := 8
    if OS.has_feature("web"):
        side = clampi(int(JavaScriptBridge.eval("Number(new URL(location.href).searchParams.get('side') || 8)")), 0, 128)
    camera.fov = 50
    add_child(camera)
    var light := DirectionalLight3D.new()
    light.rotation_degrees = Vector3(-52, -25, 0)
    add_child(light)
    var mesh := BoxMesh.new()
    var material := StandardMaterial3D.new()
    material.albedo_color = Color(0.65,0.76,0.85)
    mesh.material = material
    for z in side:
        for x in side:
            var obj := MeshInstance3D.new()
            obj.mesh = mesh
            obj.position = Vector3((x - (side - 1) / 2.0)*1.5,0,(z - (side - 1) / 2.0)*1.5)
            add_child(obj)
    if OS.has_feature("web"):
        JavaScriptBridge.eval("window.__benchCount = %d" % (get_child_count() - 2))
    camera.set_meta("distance",maxf(8,side*1.75))

func _process(_delta):
    var d: float = camera.get_meta("distance")
    var angle := ticks * 0.006
    camera.position = Vector3(d*sin(angle), d*0.67, d*cos(angle))
    camera.look_at(Vector3.ZERO)
    ticks += 1
    if OS.has_feature("web"):
        JavaScriptBridge.eval("window.__benchFrames = %d" % ticks)
    if ticks == 2 and OS.has_feature("web"):
        JavaScriptBridge.eval("window.__benchReady = true")
