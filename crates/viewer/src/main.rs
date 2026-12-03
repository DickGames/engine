#[cfg(not(target_arch = "wasm32"))]
fn main() -> Result<(), String> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    match args.as_slice(){
        [op,scene,out,rest @ ..] if op=="capture"=>{
            let path=std::path::Path::new(scene);let json=std::fs::read_to_string(path).map_err(|e|e.to_string())?;
            let time=rest.first().map_or(Ok(0.),|v|v.parse::<f32>()).map_err(|e|e.to_string())?;
            println!("{}",game_viewer::native::capture(&json,path.parent().unwrap_or_else(||std::path::Path::new(".")),out.as_ref(),960,640,time)?);Ok(())
        }
        [op,kind,scene] if op=="play"=>{
            let p=std::path::Path::new(scene);let json=std::fs::read_to_string(p).map_err(|e|e.to_string())?;
            let dir=p.parent().unwrap_or_else(||std::path::Path::new("."));
            match kind.as_str(){
                "puzzle"=>game_viewer::native::run_window_at(engine_core::Runtime::<engine_games::Puzzle>::from_json(&json)?,dir,p.file_name().ok_or("Missing scene filename")?.as_ref(),"puzzle"),
                "arcade"=>game_viewer::native::run_window_at(engine_core::Runtime::<engine_games::Arcade>::from_json(&json)?,dir,p.file_name().ok_or("Missing scene filename")?.as_ref(),"arcade"),
                _=>Err("play expects puzzle or arcade; custom games call native::run_window(runtime,asset_directory)".into())
            }
        }
        _=>Err("Usage: engine-viewer capture SCENE_OR_FRAME.json OUT.png [TIME_SECONDS] | play puzzle|arcade SCENE.json".into())
    }
}
#[cfg(target_arch = "wasm32")]
fn main() {}
