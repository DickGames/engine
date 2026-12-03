using System;
using System.Runtime.InteropServices;
using UnityEngine;

public class Grid : MonoBehaviour {
    [DllImport("__Internal")] static extern int BenchSide();
    [DllImport("__Internal")] static extern void BenchReady();
    [DllImport("__Internal")] static extern void BenchFrame(int frame, int count);
    int count;
    Camera view;
    float distance;
    int frames;
    void Start() {
        int side = 8;
#if UNITY_WEBGL && !UNITY_EDITOR
        side = Mathf.Clamp(BenchSide(), 0, 128);
#endif
        count = side * side;
        view = new GameObject("Camera").AddComponent<Camera>();
        view.fieldOfView = 50;
        view.clearFlags = CameraClearFlags.SolidColor;
        Light sun = new GameObject("Sun").AddComponent<Light>();
        sun.type = LightType.Directional;
        sun.transform.rotation = Quaternion.Euler(52, 25, 0);
        Material material = new Material(Shader.Find("Standard"));
        material.color = new Color(.65f,.76f,.85f);
        for (int z=0; z<side; z++) for (int x=0; x<side; x++) {
            var cube = GameObject.CreatePrimitive(PrimitiveType.Cube);
            Destroy(cube.GetComponent<Collider>());
            cube.GetComponent<Renderer>().sharedMaterial = material;
            cube.transform.position = new Vector3((x-(side-1)/2f)*1.5f,0,(z-(side-1)/2f)*1.5f);
        }
        distance = Mathf.Max(8,side*1.75f);
    }
    void Update() {
        float angle = frames*.006f;
        view.transform.position = new Vector3(distance*Mathf.Sin(angle),distance*.67f,-distance*Mathf.Cos(angle));
        view.transform.LookAt(Vector3.zero);
        frames++;
#if UNITY_WEBGL && !UNITY_EDITOR
        BenchFrame(frames,count);
        if (frames == 2) BenchReady();
#endif
    }
}
