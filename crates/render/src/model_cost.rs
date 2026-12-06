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
    pub palette_reuses: usize,
    pub palette_upload_bytes: usize,
}

// Slot zero is the identity binding. Candidate indices are valid only for
// this group and frame. Different rigs can share a binding only when every
// final skin matrix matches, including inverse binds and joint ordering.
pub(crate) fn palette_slot(
    bones: &mut Vec<(usize, Vec<super::Palette>)>,
    group: Option<&mut Vec<usize>>,
    owner: usize,
    matrices: Vec<super::Palette>,
) -> (usize, bool) {
    if let Some(indices) = group {
        for &i in indices.iter() {
            if bones[i].1 == matrices {
                return (i + 1, true);
            }
        }
        indices.push(bones.len());
    }
    bones.push((owner, matrices));
    (bones.len(), false)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_identical_group_palettes_share_a_binding() {
        let mut bones = vec![];
        let mut group = vec![];
        let a = [[0.; 4]; 4];
        let b = [[1.; 4]; 4];
        assert_eq!(
            palette_slot(&mut bones, Some(&mut group), 0, vec![a, b]),
            (1, false)
        );
        assert_eq!(
            palette_slot(&mut bones, Some(&mut group), 1, vec![b, a]),
            (2, false)
        );
        assert_eq!(
            palette_slot(&mut bones, Some(&mut group), 2, vec![a, b]),
            (1, true)
        );
        assert_eq!(
            palette_slot(&mut bones, Some(&mut vec![]), 3, vec![a, b]),
            (3, false)
        );
        assert_eq!(palette_slot(&mut bones, None, 4, vec![a, b]), (4, false));
        assert_eq!(bones[0].0, 0);
    }
}
