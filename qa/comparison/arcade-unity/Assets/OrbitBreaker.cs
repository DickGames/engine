using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using UnityEngine;

// Standalone benchmark port. The board, camera, colours and hit boxes come
// from the same scene.json as the Rust and Godot builds. Z is mirrored to
// retain a matching view across Unity's left-handed coordinate system.
public class OrbitBreaker : MonoBehaviour
{
    [Serializable] class CameraData { public float[] eye, target; public float fov; }
    [Serializable] class HudData { public string title, objective, message; }
    [Serializable] class BodyData { public string kind; public bool ccd; public float restitution, friction; }
    [Serializable] class Components { public bool brick; }
    [Serializable] class EntityData
    {
        public string id, shape;
        public float[] position, scale, color;
        public BodyData body;
        public Components components;
    }
    [Serializable] class SceneData { public CameraData camera; public HudData hud; public EntityData[] entities; }

    [DllImport("__Internal")] static extern void BenchReady();
    [DllImport("__Internal")] static extern void BenchFirstAction();
    GameObject actors;
    Rigidbody paddle, ball;
    HashSet<GameObject> bricks = new HashSet<GameObject>();
    Dictionary<Color, Material> palette = new Dictionary<Color, Material>();
    PhysicsMaterial surface;
    SceneData source;
    string status, message;
    int score, lives, frames;
    bool flying, serve, acceptedInput;
    float move;

    static Vector3 Position(float[] p) { return new Vector3(p[0], p[1], -p[2]); }

    void Start()
    {
        source = JsonUtility.FromJson<SceneData>(Resources.Load<TextAsset>("scene").text);
        Time.fixedDeltaTime = 1f / 60f;
        Physics.bounceThreshold = 0f;
        Camera view = new GameObject("Camera").AddComponent<Camera>();
        view.transform.position = Position(source.camera.eye);
        view.transform.LookAt(Position(source.camera.target));
        view.fieldOfView = source.camera.fov;
        view.clearFlags = CameraClearFlags.SolidColor;
        view.backgroundColor = new Color(.09f,.14f,.20f);
        var light = new GameObject("Sun").AddComponent<Light>();
        light.type = LightType.Directional;
        light.transform.rotation = Quaternion.Euler(52,25,0);
        RenderSettings.ambientMode = UnityEngine.Rendering.AmbientMode.Flat;
        RenderSettings.ambientLight = Color.gray;
        surface = new PhysicsMaterial("Perfectly elastic")
        {
            bounciness = 1f, staticFriction = 0, dynamicFriction = 0,
            bounceCombine = PhysicsMaterialCombine.Maximum,
            frictionCombine = PhysicsMaterialCombine.Minimum
        };
        Restart();
    }

    void Restart()
    {
        if (actors) { actors.SetActive(false); Destroy(actors); }
        actors = new GameObject("Level");
        bricks.Clear(); score = 0; lives = 3; flying = false; serve = false;
        status = "playing"; message = source.hud.message;
        foreach (var e in source.entities)
        {
            var obj = GameObject.CreatePrimitive(e.shape == "sphere" ? PrimitiveType.Sphere : PrimitiveType.Cube);
            obj.name = e.id;
            obj.transform.SetParent(actors.transform, false);
            obj.transform.position = Position(e.position);
            obj.transform.localScale = new Vector3(e.scale[0],e.scale[1],e.scale[2]);
            var color = new Color(e.color[0],e.color[1],e.color[2],1);
            if (!palette.TryGetValue(color, out var material))
            {
                material = new Material(Shader.Find("Standard"));
                material.color = color; material.SetFloat("_Glossiness",0);
                palette[color] = material;
            }
            obj.GetComponent<Renderer>().sharedMaterial = material;
            var collider = obj.GetComponent<Collider>();
            if (e.body == null || string.IsNullOrEmpty(e.body.kind))
            {
                collider.enabled = false;
            }
            else
            {
                collider.sharedMaterial = surface;
                if (e.body.kind != "fixed")
                {
                    var body = obj.AddComponent<Rigidbody>();
                    body.useGravity = false;
                    body.constraints = RigidbodyConstraints.FreezePositionY | RigidbodyConstraints.FreezeRotation;
                    body.linearDamping = 0; body.angularDamping = 0;
                    body.isKinematic = true;
                    if (e.id == "ball") { ball = body; obj.AddComponent<OrbitContact>().game = this; }
                    if (e.id == "paddle") paddle = body;
                }
            }
            if (e.components != null && e.components.brick) bricks.Add(obj);
        }
    }

    void Update()
    {
        if (Input.GetKeyDown(KeyCode.R)) Restart();
        move = Input.GetKey(KeyCode.A) || Input.GetKey(KeyCode.LeftArrow) ? -1f : 0f;
        if (Input.GetKey(KeyCode.D) || Input.GetKey(KeyCode.RightArrow)) move += 1f;
        serve |= Input.GetKeyDown(KeyCode.Space);
        frames++;
#if UNITY_WEBGL && !UNITY_EDITOR
        if (frames == 2) BenchReady();
#endif
    }

    void FixedUpdate()
    {
        if (status != "playing") return;
        if (!acceptedInput && (move != 0 || (serve && !flying)))
        {
            acceptedInput = true;
#if UNITY_WEBGL && !UNITY_EDITOR
            BenchFirstAction();
#endif
        }
        var pos = paddle.position;
        pos.x = Mathf.Clamp(pos.x + move * 9f * Time.fixedDeltaTime,-3.45f,3.45f);
        paddle.position = pos;
        if (!flying)
        {
            ball.position = pos + Vector3.forward * .52f;
            if (serve)
            {
                flying = true; ball.isKinematic = false;
                ball.collisionDetectionMode = CollisionDetectionMode.ContinuousDynamic;
                ball.linearVelocity = new Vector3(2.3f,0,6.2f);
                message = "Move the bat to aim each return.";
            }
        }
        if (ball.position.z < -5.7f)
        {
            lives--; flying = false; ball.linearVelocity = Vector3.zero;
            ball.collisionDetectionMode = CollisionDetectionMode.Discrete;
            ball.isKinematic = true; message = "Space to serve.";
            if (lives == 0) { status = "lost"; message = "Out of balls. Press R to restart."; }
        }
        serve = false;
    }

    public void Hit(GameObject other)
    {
        if (!flying || status != "playing") return;
        if (bricks.Remove(other))
        {
            other.SetActive(false); Destroy(other); score += 10;
            if (bricks.Count == 0)
            {
                status = "won"; message = "All blocks cleared. Press R to restart.";
                ball.linearVelocity = Vector3.zero;
                ball.collisionDetectionMode = CollisionDetectionMode.Discrete;
                ball.isKinematic = true;
            }
        }
        else if (other == paddle.gameObject)
        {
            float angle = Mathf.Clamp((ball.position.x-paddle.position.x)/.92f,-1f,1f)*.92f;
            ball.linearVelocity = new Vector3(Mathf.Sin(angle)*6.7f,0,Mathf.Cos(angle)*6.7f);
        }
    }
    void OnGUI()
    {
        if (source == null) return;
        GUI.Label(new Rect(18,14,900,90), $"{source.hud.title}    Score {score}    Lives {lives}\n{source.hud.objective}\n{message}");
    }
    void OnDestroy()
    {
        foreach (var mat in palette.Values) Destroy(mat);
        if (surface) Destroy(surface);
    }
}
