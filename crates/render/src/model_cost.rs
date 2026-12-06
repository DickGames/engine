// Per-frame submissions, independent of model residency. A multi-mesh actor
// counts once per pass even when it needs several materials or skin palettes.
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PassCost {
    pub entities: usize,
    draws: usize,
    instances: usize,
    triangles: u64,
}
impl PassCost {
    pub fn submit(&mut self, indices: u32, instances: usize) {
        self.draws += 1;
        self.instances += instances;
        self.triangles += u64::from(indices / 3) * instances as u64;
    }
}
#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelCost {
    pub forward: PassCost,
    pub shadow: PassCost,
    pub palettes: usize,
    pub palette_upload_bytes: usize,
}
