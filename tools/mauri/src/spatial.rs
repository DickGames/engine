//! SDK-owned spatial algorithms share a JSON input boundary with gameplay.
//! Only the host reads GLBs. Project scripts and project URLs never run here.
use crate::{
    outfit::{mat4_mul, transform_point},
    project::Project,
    scene3, trusted,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

fn geometry(bytes: &[u8], footprint: bool, budget: &mut usize) -> Result<Value> {
    let doc = gltf::Gltf::from_slice(bytes)?;
    let blob = doc.blob.as_deref().context("Missing GLB binary")?;
    let scene = doc
        .default_scene()
        .or_else(|| doc.scenes().next())
        .context("Missing model scene")?;
    let identity = std::array::from_fn(|c| std::array::from_fn(|r| if c == r { 1. } else { 0. }));
    let mut stack: Vec<_> = scene.nodes().map(|n| (n, identity)).collect();
    let mut visited = HashSet::new();
    let mut lo = [f32::INFINITY; 3];
    let mut hi = [f32::NEG_INFINITY; 3];
    let mut points = vec![];
    while let Some((node, parent)) = stack.pop() {
        ensure!(visited.insert(node.index()), "Repeated model node");
        let world = mat4_mul(&parent, &node.transform().matrix());
        stack.extend(node.children().map(|n| (n, world)));
        let Some(mesh) = node.mesh() else { continue };
        for part in mesh.primitives() {
            let reader = part.reader(|b| (b.index() == 0).then_some(blob));
            let positions = reader.read_positions().context("Missing model positions")?;
            ensure!(positions.len() <= 2_000_000, "Too many positions");
            let vertices: Vec<_> = positions.collect();
            let mut add = |index: usize| -> Result<()> {
                *budget = budget.checked_sub(1).context("Spatial vertex limit")?;
                let q = transform_point(
                    &world,
                    *vertices.get(index).context("Invalid vertex index")?,
                );
                for k in 0..3 {
                    ensure!(q[k].is_finite(), "Invalid position");
                    lo[k] = lo[k].min(q[k]);
                    hi[k] = hi[k].max(q[k]);
                }
                if footprint {
                    points.push(q);
                }
                Ok(())
            };
            if let Some(indices) = reader.read_indices() {
                for i in indices.into_u32() {
                    add(i as usize)?;
                }
            } else {
                for i in 0..vertices.len() {
                    add(i)?;
                }
            }
        }
    }
    ensure!(lo[0].is_finite(), "Missing geometry");
    Ok(
        json!({"bounds":{"min":lo,"max":hi},"points":points,"animated":doc.animations().next().is_some()||doc.skins().next().is_some()}),
    )
}
pub fn query(
    p: &Project,
    path: &str,
    scene: &Value,
    source: &Value,
    args: &Value,
) -> Result<Value> {
    let mut models = json!({});
    let mut budget = 2_000_000;
    for entity in scene["entities"].as_array().into_iter().flatten() {
        if args["op"] == "relative" || (args["op"] == "onTop" && entity["id"] != args["id"]) {
            continue;
        }
        let Some(asset) = entity["asset"].as_str() else {
            continue;
        };
        if models.get(asset).is_some() {
            continue;
        }
        let name = scene3::source_from(path, asset)?;
        ensure!(
            name.starts_with("assets/") && name.ends_with(".glb"),
            "Expected project GLB"
        );
        models[asset] = geometry(&p.read(&name)?, args["op"] == "onTop", &mut budget)?;
    }
    let data = json!({"path":path,"scene":scene,"source":source,"args":args,"models":models});
    trusted::evaluate(
        &[("core.mjs", include_bytes!("../../spatial-core.mjs"))],
        &data,
        r#"(async()=>{
        const core=await import('/core.mjs')
        const {scene,source,path,args:a,models}=await (await fetch('/input.json')).json()
        const load=(_,asset)=>models[asset]
        if (a.op==='relative'||a.op==='onTop') {
            await core.spatialEdit(scene,a,load,path,new Map())
            return scene.entities.find(e=>e.id===a.id).position
        }
        if ('requirePlacement' in a){await core.verifyPlacement(load,path,scene,a.requirePlacement);return true}
        if ('route' in a)return core.inspectPath(load,path,scene,a.route)
        if ('placement' in a){
            const r=await core.placement(load,path,scene,a.placement)
            if (a.placement.edit){
                if(!a.expanded&&source.instances?.length)throw Error('Use expanded:true to include prefab obstacles')
                r.edit=r.found&&r.distance>0?{path,requirePlacement:a.placement,operations:core.placementEdit(source,scene,a.placement.ids,r.offset)}:null
            }
            return r
        }
        return core.inspectArea(load,path,scene,a.area,a.limit,a.near)
    })()"#,
    )
}
