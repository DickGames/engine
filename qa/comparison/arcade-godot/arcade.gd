extends Node3D

var camera := Camera3D.new()
var paddle: AnimatableBody3D
var ball: RigidBody3D
var hud := Label.new()
var score := 0
var lives := 3
var bricks := 0
var status := "playing"
var message := "Space to serve."
var flying := false
var ticks := 0
var frames := 0
var accepted_input := false
var pending_contact: Array[Node3D] = []
var autoplay := false
var autoplay_miss := false
var actors := Node3D.new()
var source: Dictionary

func vector(a: Array) -> Vector3:
    return Vector3(float(a[0]), float(a[1]), float(a[2]))

func _ready():
    source = JSON.parse_string(FileAccess.get_file_as_string("res://scene.json"))
    autoplay = "--autoplay" in OS.get_cmdline_user_args()
    autoplay_miss = "--miss" in OS.get_cmdline_user_args()
    add_child(camera)
    camera.fov = float(source.camera.fov)
    camera.position = vector(source.camera.eye)
    camera.look_at(vector(source.camera.target))
    var light := DirectionalLight3D.new()
    light.rotation_degrees = Vector3(-52, -25, 0)
    add_child(light)
    var env := Environment.new()
    env.background_mode = Environment.BG_COLOR
    env.background_color = Color(0.09, 0.14, 0.20)
    env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
    env.ambient_light_color = Color.WHITE
    env.ambient_light_energy = 0.48
    camera.environment = env
    add_child(actors)
    add_child(hud)
    hud.position = Vector2(18,14)
    hud.add_theme_constant_override("outline_size", 4)
    hud.add_theme_color_override("font_outline_color", Color(0.05,0.07,0.1))
    for e in source.entities:
        add_entity(e)
    update_hud()

func add_entity(e: Dictionary):
    var size := vector(e.scale)
    var root: Node3D
    var kind: String = e.get("body",{}).get("kind","")
    match kind:
        "dynamic":
            ball = RigidBody3D.new()
            ball.gravity_scale = 0.
            ball.axis_lock_linear_y = true
            ball.lock_rotation = true
            ball.continuous_cd = true
            ball.linear_damp_mode = RigidBody3D.DAMP_MODE_REPLACE
            ball.linear_damp = 0
            ball.contact_monitor = true
            ball.max_contacts_reported = 8
            ball.body_entered.connect(on_hit)
            root = ball
        "kinematic":
            paddle = AnimatableBody3D.new()
            paddle.sync_to_physics = false
            root = paddle
        "fixed":
            root = StaticBody3D.new()
        _:
            root = Node3D.new()
    actors.add_child(root)
    root.name = e.id
    root.position = vector(e.position)
    var sphere: bool = e.get("shape","box") == "sphere"
    var geometry := MeshInstance3D.new()
    var mat := StandardMaterial3D.new()
    mat.albedo_color = Color(e.color[0],e.color[1],e.color[2],1)
    mat.roughness = 1.
    if sphere:
        var mesh := SphereMesh.new()
        mesh.radius = size.x/2
        mesh.height = size.y
        mesh.radial_segments = 16
        mesh.rings = 8
        geometry.mesh = mesh
    else:
        var mesh := BoxMesh.new()
        mesh.size = size
        geometry.mesh = mesh
    geometry.material_override = mat
    root.add_child(geometry)
    if kind != "":
        var c := CollisionShape3D.new()
        if sphere:
            var shape := SphereShape3D.new()
            shape.radius = size.x / 2
            c.shape = shape
        else:
            var shape := BoxShape3D.new()
            shape.size = size
            c.shape = shape
        root.add_child(c)
        var pm := PhysicsMaterial.new()
        pm.bounce = 1.
        pm.friction = 0.
        root.set("physics_material_override",pm)
    if e.get("components",{}).has("brick"):
        root.add_to_group("bricks")
        bricks += 1

func on_hit(body: Node):
    pending_contact.append(body as Node3D)

func update_hud():
    hud.text = "%s    Score %d    Lives %d\n%s\n%s" % [source.hud.title,score,lives,source.hud.objective,message]
    if OS.has_feature("web"):
        var progress := {"score":score,"lives":lives,"status":status,"tick":ticks}
        JavaScriptBridge.eval("window.__arcadeState=" + JSON.stringify(progress))

func _process(_dt):
    frames += 1
    if frames == 2 and OS.has_feature("web"):
        JavaScriptBridge.eval("window.__benchReady=true")
    if Input.is_key_pressed(KEY_R):
        get_tree().reload_current_scene()

func finish(result: String):
    status = result
    ball.freeze = true
    message = "All blocks cleared. Press R to restart." if result == "won" else "Out of balls. Press R to restart."
    update_hud()
    if autoplay:
        print("ORBIT_RESULT ", status, " ", score, " ", lives)
        get_tree().quit(0 if (result == "lost" if autoplay_miss else result == "won") else 1)

func _physics_process(dt):
    if status != "playing": return
    ticks += 1
    if autoplay and ticks > 30000:
        print("ORBIT_TIMEOUT ",score," ",lives, " ", ball.position, " ", ball.linear_velocity)
        get_tree().quit(2)
        return
    var move := Input.get_axis("ui_left","ui_right")
    if Input.is_key_pressed(KEY_A): move = -1.
    if Input.is_key_pressed(KEY_D): move = 1.
    var serve := Input.is_action_just_pressed("ui_accept")
    if autoplay:
        var aim := ball.position.x + 0.43*sin(ticks*0.018)
        move = clampf((aim - paddle.position.x)*11.,-1.,1.)
        if autoplay_miss: move = -1. if ball.position.x >= 0. else 1.
        serve = ticks%45 == 0
    if not accepted_input and (move != 0 or (serve and not flying)):
        accepted_input = true
        if OS.has_feature("web"):
            JavaScriptBridge.eval("window.__firstActionMs ??= performance.now()")
    paddle.position.x = clampf(paddle.position.x + move*9.*dt,-3.45,3.45)
    if not flying:
        ball.freeze = true
        ball.position = paddle.position + Vector3(0,0,-0.52)
        if serve:
            ball.freeze = false
            ball.sleeping = false
            ball.linear_velocity = Vector3(2.3,0,-6.2)
            flying = true
            message = "Move the bat to aim each return."
            update_hud()
        pending_contact.clear()
        return
    for other in pending_contact:
        if !is_instance_valid(other) or other.is_queued_for_deletion(): continue
        if other.is_in_group("bricks"):
            other.queue_free()
            bricks -= 1
            score += 10
            update_hud()
        elif other == paddle:
            var angle := clampf((ball.position.x-paddle.position.x)/0.92,-1.,1.)*0.92
            ball.linear_velocity = Vector3(sin(angle)*6.7,0,-cos(angle)*6.7)
    pending_contact.clear()
    if bricks == 0:
        finish("won")
    elif ball.position.z > 5.7:
        lives -= 1
        flying = false
        message = "Space to serve."
        update_hud()
        if lives == 0: finish("lost")
