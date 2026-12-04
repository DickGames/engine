//! Independently addressable index pages. A cut expands only the requested
//! slices into the pass stream. Vertex positions shared across pages remain
//! bit-identical. No decompression cache or per-page heap allocation.
use super::{ClusterStats, Range, LIMIT};

const PAGE: usize = 3 * LIMIT;
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
enum Page {
    Byte(u32, usize),
    Short(u32, usize),
    Wide(usize),
}
#[derive(Default)]
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
pub(super) struct Pages {
    pages: Vec<Page>,
    #[cfg_attr(feature = "baking", serde(with = "serde_bytes"))]
    bytes: Vec<u8>,
    shorts: Vec<u16>,
    wide: Vec<u32>,
}
impl Pages {
    pub(super) fn relocate(&mut self, offset: u32) {
        for page in &mut self.pages {
            if let Page::Byte(base, _) | Page::Short(base, _) = page {
                *base += offset;
            }
        }
        for index in &mut self.wide {
            *index += offset;
        }
    }
    pub(super) fn pack(indices: &[u32], base: u32) -> Self {
        let mut result = Self::default();
        for chunk in indices.chunks(PAGE) {
            let lo = *chunk.iter().min().unwrap();
            let span = chunk.iter().max().unwrap() - lo;
            let page = if u8::try_from(span).is_ok() {
                let offset = result.bytes.len();
                result.bytes.extend(chunk.iter().map(|i| (i - lo) as u8));
                Page::Byte(base + lo, offset)
            } else if u16::try_from(span).is_ok() {
                let offset = result.shorts.len();
                result.shorts.extend(chunk.iter().map(|i| (i - lo) as u16));
                Page::Short(base + lo, offset)
            } else {
                let offset = result.wide.len();
                result.wide.extend(chunk.iter().map(|i| base + i));
                Page::Wide(offset)
            };
            result.pages.push(page);
        }
        result.pages.shrink_to_fit();
        result.bytes.shrink_to_fit();
        result.shorts.shrink_to_fit();
        result.wide.shrink_to_fit();
        result
    }

    pub(super) fn bytes(&self) -> usize {
        self.pages.capacity() * std::mem::size_of::<Page>()
            + self.bytes.capacity()
            + self.shorts.capacity() * 2
            + self.wide.capacity() * 4
    }

    pub(super) fn append(
        &self,
        mut range: Range<usize>,
        out: &mut Vec<u32>,
        stats: &mut ClusterStats,
    ) {
        out.reserve(range.len());
        while !range.is_empty() {
            let local = range.start % PAGE;
            let len = range.len().min(PAGE - local);
            let width = match self.pages[range.start / PAGE] {
                Page::Byte(base, offset) => {
                    let at = offset + local;
                    out.extend(
                        self.bytes[at..at + len]
                            .iter()
                            .map(|&i| base + u32::from(i)),
                    );
                    1
                }
                Page::Short(base, offset) => {
                    let at = offset + local;
                    out.extend(
                        self.shorts[at..at + len]
                            .iter()
                            .map(|&i| base + u32::from(i)),
                    );
                    2
                }
                Page::Wide(offset) => {
                    let at = offset + local;
                    out.extend_from_slice(&self.wide[at..at + len]);
                    4
                }
            };
            range.start += len;
            stats.index_page_reads += 1;
            stats.index_bytes += len as u32 * width;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixed_width_pages_support_partial_reads_and_large_bases() {
        let mut data: Vec<u32> = (0..PAGE as u32).map(|i| 70000 + i % 256).collect();
        data.extend((0..PAGE as u32).map(|i| i % 2 * 65535));
        data.extend([0, 65536, 1]);
        let pages = Pages::pack(&data, 120000);
        assert!(pages.bytes() < data.len() * 2);
        let mut out = vec![13];
        let mut stats = ClusterStats::default();
        pages.append(PAGE - 3..2 * PAGE + 2, &mut out, &mut stats);
        assert_eq!(out[0], 13);
        assert!(out[1..]
            .iter()
            .copied()
            .eq(data[PAGE - 3..2 * PAGE + 2].iter().map(|i| i + 120000)));
        assert_eq!(stats.index_page_reads, 3);
        assert_eq!(stats.index_bytes, (3 + PAGE * 2 + 8) as u32);
    }
}
