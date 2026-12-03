using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEditor.Build.Reporting;
using UnityEngine;

public static class BuildGrid {
    public static void Export() {
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene);
        new GameObject("Grid").AddComponent<Grid>();
        const string path = "Assets/Grid.unity";
        EditorSceneManager.SaveScene(scene,path);
        PlayerSettings.defaultWebScreenWidth=960;
        PlayerSettings.defaultWebScreenHeight=540;
        PlayerSettings.WebGL.compressionFormat=WebGLCompressionFormat.Disabled;
        var result = BuildPipeline.BuildPlayer(new []{path}, "dist", BuildTarget.WebGL,BuildOptions.None);
        if(result.summary.result!=BuildResult.Succeeded) throw new System.Exception("WebGL export failed");
    }
}
