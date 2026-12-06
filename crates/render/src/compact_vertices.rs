// Keep source order and every vertex attribute. A shared glTF accessor can
// include vertices used only by other primitives or wardrobe variants.
pub(super) fn compact<T: Copy>(vertices: &mut Vec<T>, indices: &mut [u32]) {
    let n = vertices.len();
    if n == 0 || indices.is_empty() || n > u32::MAX as usize {
        return;
    }
    if indices.len() == n && indices.iter().enumerate().all(|(i, &v)| i == v as usize) {
        return;
    }
    let mut remap = vec![u32::MAX; n];
    let mut used = 0;
    for &index in indices.iter() {
        // Preserve the caller's existing invalid-input handling.
        let Some(slot) = remap.get_mut(index as usize) else {
            return;
        };
        if *slot == u32::MAX {
            *slot = 0;
            used += 1;
            if used == n {
                return;
            }
        }
    }
    let mut next = 0;
    for (old, slot) in remap.iter_mut().enumerate() {
        if *slot != u32::MAX {
            if old != next {
                vertices[next] = vertices[old];
            }
            *slot = next as u32;
            next += 1;
        }
    }
    vertices.truncate(next);
    for index in indices {
        *index = remap[*index as usize];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_seams_winding_and_repeated_indices() {
        let mut vertices = vec![(1, 2), (9, 9), (1, 3), (2, 4), (8, 8)];
        let mut indices = [3, 0, 2, 2, 0, 3];
        let original = indices.map(|i| vertices[i as usize]);
        compact(&mut vertices, &mut indices);
        assert_eq!(vertices, [(1, 2), (1, 3), (2, 4)]);
        assert_eq!(indices, [2, 0, 1, 1, 0, 2]);
        assert_eq!(indices.map(|i| vertices[i as usize]), original);
    }

    #[test]
    fn sparse_large_source_can_use_short_gpu_indices() {
        let mut vertices: Vec<_> = (0..70000).collect();
        let mut indices = [69999, 4, 65536];
        compact(&mut vertices, &mut indices);
        assert_eq!(vertices, [4, 65536, 69999]);
        assert_eq!(indices, [2, 0, 1]);
    }

    #[test]
    fn dense_empty_and_invalid_are_unchanged() {
        for mut indices in [vec![1, 0, 2], vec![], vec![2, 9, 0]] {
            let mut vertices = vec![1, 2, 3];
            let before = indices.clone();
            compact(&mut vertices, &mut indices);
            assert_eq!(indices, before);
            assert_eq!(vertices, [1, 2, 3]);
        }
    }
}
