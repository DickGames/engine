//! Binary cache for trusted build artifacts. Rebuild producer and consumer together
//! when changing serialized layouts (including the physics library's BVH).
use bincode::Options;
use serde::{de::DeserializeOwned, Serialize};

const VERSION: &[u8; 8] = b"DGPG\x01\0\0\0";
pub fn is_page(bytes: &[u8]) -> bool {
    bytes.starts_with(b"DGPG")
}
pub fn encode<T: Serialize>(schema: u32, value: &T) -> Result<Vec<u8>, String> {
    let mut bytes = VERSION.to_vec();
    bytes.extend(schema.to_le_bytes());
    bincode::options()
        .serialize_into(&mut bytes, value)
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}
pub fn decode<T: DeserializeOwned>(schema: u32, bytes: &[u8]) -> Result<T, String> {
    let payload = bytes
        .strip_prefix(VERSION)
        .and_then(|b| b.strip_prefix(&schema.to_le_bytes()))
        .ok_or("Unsupported geometry page or application schema")?;
    bincode::options()
        .reject_trailing_bytes()
        .deserialize(payload)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{VisibilityGroups, VisibilityPage};
    use glam::Vec3;
    #[test]
    fn versioned_bvh_round_trip() {
        let page = VisibilityPage::build([(1, [[-2., -2., 1.], [2., -2., 1.], [0., 2., 1.]])]);
        let bytes = encode(7, &page).unwrap();
        let mut groups = VisibilityGroups::default();
        groups.insert(None, decode(7, &bytes).unwrap());
        assert_eq!(groups.blockers(Vec3::ZERO, Vec3::Z * 2., 0.), 2);
        assert!(decode::<VisibilityPage>(8, &bytes).is_err());
        assert!(decode::<VisibilityPage>(7, &bytes[..bytes.len() - 1]).is_err());
    }
}
