//! The parts of the PNG format pkg reads and writes: chunks, and the per-scanline filters of
//! 8-bit RGBA and RGB images without interlacing, the only kinds it decodes or encodes.

use std::borrow::Cow;
use std::io::Write;

use flate2::Compression;
use flate2::write::ZlibEncoder;

pub(super) const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The header after the width and height: 8-bit RGBA, standard compression and filtering, not
/// interlaced.
pub(super) const RGBA: [u8; 5] = [8, 6, 0, 0, 0];
/// The same for 8-bit RGB.
const RGB: [u8; 5] = [8, 2, 0, 0, 0];
/// None, Sub, Up, Average and Paeth.
const FILTERS: [u8; 5] = [0, 1, 2, 3, 4];

/// The width and height in `png`'s header.
pub(super) fn size(png: &[u8]) -> Option<(u32, u32)> {
    let (_, header) = chunks(png)?.find(|(kind, _)| kind == b"IHDR")?;
    let side = |at: usize| header.get(at..at + 4)?.try_into().ok().map(u32::from_be_bytes);
    Some((side(0)?, side(4)?))
}

/// A standard PNG of `rgba`: rows of straight RGBA, `width` pixels each. An opaque image is
/// written as RGB, which loses nothing and leaves a quarter fewer bytes to compress.
pub(super) fn encode(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let opaque = rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == u8::MAX);
    let (form, pixel, samples) = if opaque {
        let rgb = rgba
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|pixel| [pixel[0], pixel[1], pixel[2]])
            .collect();
        (RGB, 3, Cow::Owned(rgb))
    } else {
        (RGBA, 4, Cow::Borrowed(rgba))
    };
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    let filtered = filter(&samples, width as usize * pixel, pixel);
    encoder.write_all(&filtered).expect("compressing into memory cannot fail");
    let image = encoder.finish().expect("compressing into memory cannot fail");
    let mut header = Vec::with_capacity(13);
    header.extend(width.to_be_bytes());
    header.extend(height.to_be_bytes());
    header.extend(form);
    let mut output = SIGNATURE.to_vec();
    chunk(&mut output, b"IHDR", &header);
    chunk(&mut output, b"IDAT", &image);
    chunk(&mut output, b"IEND", &[]);
    output
}

/// Each row of `samples`, `row` bytes of `pixel`-byte pixels, after its filter type and behind
/// the filter whose output has the smallest sum of magnitudes as signed bytes: libpng's choice
/// of the filter that deflate compresses best.
fn filter(samples: &[u8], row: usize, pixel: usize) -> Vec<u8> {
    let mut output = Vec::with_capacity(samples.len() + samples.len() / row);
    let first = vec![0; row];
    let mut candidate = vec![0; row];
    let mut best = vec![0; row];
    for (index, line) in samples.chunks_exact(row).enumerate() {
        let above = if index == 0 { &first[..] } else { &samples[(index - 1) * row..index * row] };
        let mut chosen = (0, u64::MAX);
        for filter in FILTERS {
            filter_line(filter, line, above, pixel, &mut candidate);
            let cost = candidate.iter().map(|&byte| u64::from(byte.min(byte.wrapping_neg()))).sum();
            if cost < chosen.1 {
                chosen = (filter, cost);
                std::mem::swap(&mut best, &mut candidate);
            }
        }
        output.push(chosen.0);
        output.extend_from_slice(&best);
    }
    output
}

/// `line` of `pixel`-byte pixels behind `filter`, given the unfiltered line `above` it.
fn filter_line(filter: u8, line: &[u8], above: &[u8], pixel: usize, output: &mut [u8]) {
    for column in 0..line.len() {
        let left = if column >= pixel { line[column - pixel] } else { 0 };
        let up_left = if column >= pixel { above[column - pixel] } else { 0 };
        let predicted = predict(filter, left, above[column], up_left).expect("a known filter");
        output[column] = line[column].wrapping_sub(predicted);
    }
}

/// Reverses PNG's per-scanline filters (each line starts with its filter type) for rows of
/// `row` bytes of `pixel`-byte pixels.
pub(super) fn unfilter(filtered: &[u8], row: usize, pixel: usize) -> Option<Vec<u8>> {
    let mut pixels: Vec<u8> = Vec::with_capacity(filtered.len());
    for (index, line) in filtered.chunks(row + 1).enumerate() {
        let (&filter, data) = line.split_first()?;
        let start = index * row;
        for column in 0..row {
            let left = if column >= pixel { pixels[start + column - pixel] } else { 0 };
            let up = if index > 0 { pixels[start - row + column] } else { 0 };
            let up_left =
                if index > 0 && column >= pixel { pixels[start - row + column - pixel] } else { 0 };
            pixels.push(data.get(column)?.wrapping_add(predict(filter, left, up, up_left)?));
        }
    }
    Some(pixels)
}

/// What filter type `filter` predicts a byte to be from the bytes before it on its line
/// (`left`), above it (`up`), and above that (`up_left`); `None` for an unknown type.
fn predict(filter: u8, left: u8, up: u8, up_left: u8) -> Option<u8> {
    match filter {
        0 => Some(0),
        1 => Some(left),
        2 => Some(up),
        3 => u8::try_from((u16::from(left) + u16::from(up)) / 2).ok(),
        4 => Some(paeth(left, up, up_left)),
        _ => None,
    }
}

fn paeth(left: u8, up: u8, up_left: u8) -> u8 {
    let estimate = i16::from(left) + i16::from(up) - i16::from(up_left);
    let distance = |value: u8| (estimate - i16::from(value)).abs();
    if distance(left) <= distance(up) && distance(left) <= distance(up_left) {
        left
    } else if distance(up) <= distance(up_left) {
        up
    } else {
        up_left
    }
}

/// The chunks after the signature, as (type, data), stopping at the first malformed one.
pub(super) fn chunks(png: &[u8]) -> Option<impl Iterator<Item = ([u8; 4], &[u8])>> {
    let mut rest = png.strip_prefix(SIGNATURE)?;
    Some(std::iter::from_fn(move || {
        let length = usize::try_from(u32::from_be_bytes(rest.get(..4)?.try_into().ok()?)).ok()?;
        let kind: [u8; 4] = rest.get(4..8)?.try_into().ok()?;
        let data = rest.get(8..8 + length)?;
        rest = rest.get(12 + length..)?;
        Some((kind, data))
    }))
}

fn chunk(output: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    let length = u32::try_from(data.len()).unwrap_or(u32::MAX);
    output.extend(length.to_be_bytes());
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(kind);
    hasher.update(data);
    output.extend(kind);
    output.extend(data);
    output.extend(hasher.finalize().to_be_bytes());
}

#[cfg(test)]
pub(super) mod tests {
    use std::io::Read;

    use flate2::read::ZlibDecoder;

    use super::*;

    /// What a PNG this module wrote holds: its width, height, header form, straight RGBA pixels
    /// (opaque when it is RGB), and the filter type of each row.
    pub(in crate::server::ipa) struct Decoded {
        pub width: u32,
        pub height: u32,
        pub form: [u8; 5],
        pub rgba: Vec<u8>,
        pub filters: Vec<u8>,
    }

    pub(in crate::server::ipa) fn decode(png: &[u8]) -> Decoded {
        let mut found = chunks(png).unwrap();
        let (kind, header) = found.next().unwrap();
        assert_eq!(&kind, b"IHDR");
        let form: [u8; 5] = header[8..13].try_into().unwrap();
        let pixel = if form == RGB { 3 } else { 4 };
        assert!(form == RGB || form == RGBA, "{form:?}");
        let (width, height) = size(png).unwrap();
        let (kind, data) = found.next().unwrap();
        assert_eq!(&kind, b"IDAT");
        let mut filtered = Vec::new();
        ZlibDecoder::new(data).read_to_end(&mut filtered).unwrap();
        let row = width as usize * pixel;
        let filters = filtered.chunks(row + 1).map(|line| line[0]).collect();
        let samples = unfilter(&filtered, row, pixel).unwrap();
        let rgba =
            samples.chunks(pixel).flat_map(|p| [p[0], p[1], p[2], p.get(3).map_or(255, |a| *a)]);
        Decoded { width, height, form, rgba: rgba.collect(), filters }
    }

    #[test]
    fn predictions_follow_the_png_specification() {
        assert_eq!(predict(0, 10, 20, 30), Some(0));
        assert_eq!(predict(1, 10, 20, 30), Some(10));
        assert_eq!(predict(2, 10, 20, 30), Some(20));
        assert_eq!(predict(3, 255, 254, 0), Some(254), "the sum must not overflow a byte");
        assert_eq!(predict(3, 10, 21, 0), Some(15), "the average rounds down");
        // Paeth estimates left + up - up_left and takes the nearest of the three, preferring
        // left, then up.
        assert_eq!(predict(4, 10, 20, 15), Some(15));
        assert_eq!(predict(4, 10, 20, 5), Some(20));
        assert_eq!(predict(4, 20, 10, 5), Some(20));
        assert_eq!(predict(4, 10, 10, 10), Some(10));
        assert_eq!(predict(4, 100, 0, 200), Some(0));
        assert_eq!(predict(5, 10, 20, 30), None);
    }

    #[test]
    fn every_filter_is_reversed() {
        let above: Vec<u8> = (0..16u8).map(|value| value.wrapping_mul(37)).collect();
        let line: Vec<u8> = (0..16u8).map(|value| value.wrapping_mul(91).wrapping_add(5)).collect();
        for (filter, pixel) in FILTERS.into_iter().flat_map(|filter| [(filter, 3), (filter, 4)]) {
            let mut filtered = vec![0; line.len()];
            filter_line(filter, &line, &above, pixel, &mut filtered);
            let rows = [&[2][..], &above, &[filter], &filtered].concat();
            let pixels = unfilter(&rows, line.len(), pixel).unwrap();
            assert_eq!(pixels[line.len()..], line, "filter {filter}, {pixel}-byte pixels");
        }
    }

    #[test]
    fn each_row_gets_the_filter_that_leaves_the_least() {
        // A row of one color is all zeros after Sub; a row equal to the one above it, after Up.
        let flat: Vec<u8> = [90, 160, 30, 200].repeat(8);
        let ramp: Vec<u8> = (0..32u8).map(|value| value.wrapping_mul(53)).collect();
        let rgba = [&flat[..], &ramp, &ramp].concat();
        let decoded = decode(&encode(8, 3, &rgba));
        assert_eq!((decoded.width, decoded.height, decoded.form), (8, 3, RGBA));
        assert_eq!(decoded.rgba, rgba);
        assert_eq!(decoded.filters[0], 1);
        assert_eq!(decoded.filters[2], 2);
    }

    #[test]
    fn an_opaque_image_is_written_without_its_alpha_channel() {
        let rgba: Vec<u8> =
            (0..48u8).map(|value| if value % 4 == 3 { 255 } else { value }).collect();
        let decoded = decode(&encode(4, 3, &rgba));
        assert_eq!((decoded.width, decoded.height, decoded.form), (4, 3, RGB));
        assert_eq!(decoded.rgba, rgba);
    }

    #[test]
    fn unknown_filters_and_short_rows_are_refused() {
        assert_eq!(unfilter(&[5, 1, 2, 3, 4], 4, 4), None);
        assert_eq!(unfilter(&[0, 1, 2], 4, 4), None);
    }
}
