using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using UnityEngine;

public class Grid : MonoBehaviour {
    [Serializable] public class Box { public float[] position, scale, color; }
    [Serializable] public class Frame { public float[] eye, target; }
    [Serializable] public class District { public Box[] entities; public Frame[] cameras; }
    [DllImport("__Internal")] static extern void DistrictReady();
    [DllImport("__Internal")] static extern int DistrictStep(int done);
    District data;
    Camera view;
    int index;
    // Mirror Z for Unity's camera convention.
    static Vector3 Point(float[] v) => new Vector3(v[0],v[1],-v[2]);
    void Pose(Frame f) {
        view.transform.position = Point(f.eye);
        view.transform.LookAt(Point(f.target));
    }
    void Start() {
        QualitySettings.antiAliasing = 0;
        data = JsonUtility.FromJson<District>(Resources.Load<TextAsset>("district").text);
        view = new GameObject("Camera").AddComponent<Camera>();
        view.fieldOfView = 50;
        view.clearFlags = CameraClearFlags.SolidColor;
        var sun = new GameObject("Sun").AddComponent<Light>();
        sun.type = LightType.Directional;
        sun.transform.rotation = Quaternion.Euler(45,-35,0);
        var materials = new Dictionary<Color,Material>();
        foreach (var item in data.entities) {
            var cube = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(cube.GetComponent<Collider>());
            cube.transform.position = Point(item.position);
            var s = item.scale;
            cube.transform.localScale = new Vector3(s[0],s[1],s[2]);
            var c = item.color;
            var color = new Color(c[0],c[1],c[2]);
            if (!materials.ContainsKey(color))
                materials[color] = new Material(cube.GetComponent<Renderer>().sharedMaterial) { color=color };
            cube.GetComponent<Renderer>().sharedMaterial = materials[color];
        }
        Pose(data.cameras[0]);
        DistrictReady();
    }
    void Update() {
        bool done = index+1 == data.cameras.Length;
        if (DistrictStep(done?1:0)==0) return;
        if (done) enabled=false;
        else Pose(data.cameras[++index]);
    }
}
