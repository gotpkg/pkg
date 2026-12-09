//! App icons as the server's artwork: a standard PNG, converted from the form Xcode leaves in an
//! iOS app.
//!
//! Xcode "optimizes" PNGs for iOS: a `CgBI` chunk comes first, the image data is raw deflate
//! without zlib's header and checksum, and pixels are BGRA with premultiplied alpha. Browsers and
//! image libraries cannot read that, so the icon is decoded, converted to straight RGBA, and
//! written again as an ordinary PNG with no filtering.

use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::DeflateDecoder;
use flate2::write::ZlibEncoder;

const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The largest icon converted; an app icon is 1024 pixels square at most.
const MAX_SIDE: u32 = 2048;

/// The icon's width in pixels, from its header, to choose the largest of several.
pub(crate) fn width(png: &[u8]) -> Option<u32> {
    chunks(png)?.find(|(kind, _)| kind == b"IHDR").and_then(|(_, data)| {
        data.get(..4).and_then(|bytes| bytes.try_into().ok()).map(u32::from_be_bytes)
    })
}

/// A standard PNG of `png`: unchanged when it already is one, converted when it is Apple's CgBI
/// form. `None` for anything else, including interlaced or non-RGBA CgBI images.
pub(crate) fn standard_png(png: &[u8]) -> Option<Vec<u8>> {
    let mut found = chunks(png)?.peekable();
    if found.peek().is_some_and(|(kind, _)| kind != b"CgBI") {
        return found.any(|(kind, _)| kind == *b"IHDR").then(|| png.to_vec());
    }
    let mut header = None;
    let mut deflated = Vec::new();
    for (kind, data) in found {
        match &kind {
            b"IHDR" => header = Some(data.to_vec()),
            b"IDAT" => deflated.extend_from_slice(data),
            _ => {}
        }
    }
    let header = header?;
    let side = |at: usize| header.get(at..at + 4)?.try_into().ok().map(u32::from_be_bytes);
    let (width, height) = (side(0)?, side(4)?);
    // 8-bit RGBA, standard compression and filtering, not interlaced.
    if header.get(8..13)? != [8, 6, 0, 0, 0] || width > MAX_SIDE || height > MAX_SIDE {
        return None;
    }
    let row = usize::try_from(width).ok()? * 4;
    let rows = usize::try_from(height).ok()?;
    let expected = (row + 1) * rows;
    let mut filtered = Vec::new();
    DeflateDecoder::new(&deflated[..])
        .take(u64::try_from(expected).ok()? + 1)
        .read_to_end(&mut filtered)
        .ok()?;
    if filtered.len() != expected {
        return None;
    }
    let pixels = unfilter(&filtered, row)?;
    png_from_premultiplied_bgra(width, height, &pixels)
}

/// A standard PNG of `pixels`: rows of BGRA with premultiplied alpha, `width` pixels each, as
/// both Apple's PNGs and its asset catalogs store them.
pub(crate) fn png_from_premultiplied_bgra(
    width: u32,
    height: u32,
    pixels: &[u8],
) -> Option<Vec<u8>> {
    let row = usize::try_from(width).ok()? * 4;
    if width == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return None;
    }
    if pixels.len() != row * usize::try_from(height).ok()? {
        return None;
    }
    let mut scanlines = Vec::with_capacity(pixels.len() + pixels.len() / row);
    for line in pixels.chunks(row) {
        scanlines.push(0);
        for pixel in line.chunks(4) {
            scanlines.extend(straight_rgba([pixel[0], pixel[1], pixel[2], pixel[3]]));
        }
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(&scanlines).ok()?;
    let image = encoder.finish().ok()?;
    let mut header = Vec::with_capacity(13);
    header.extend(width.to_be_bytes());
    header.extend(height.to_be_bytes());
    // 8-bit RGBA, standard compression and filtering, not interlaced.
    header.extend([8, 6, 0, 0, 0]);
    let mut output = SIGNATURE.to_vec();
    chunk(&mut output, b"IHDR", &header);
    chunk(&mut output, b"IDAT", &image);
    chunk(&mut output, b"IEND", &[]);
    Some(output)
}

/// BGRA with premultiplied alpha to straight RGBA.
fn straight_rgba([blue, green, red, alpha]: [u8; 4]) -> [u8; 4] {
    if alpha == 0 {
        return [0, 0, 0, 0];
    }
    let straight = |value: u8| {
        let scaled = (u32::from(value) * 255 + u32::from(alpha) / 2) / u32::from(alpha);
        u8::try_from(scaled.min(255)).unwrap_or(u8::MAX)
    };
    [straight(red), straight(green), straight(blue), alpha]
}

/// Reverses PNG's per-scanline filters (each line starts with its filter type) for 4-byte
/// pixels.
fn unfilter(filtered: &[u8], row: usize) -> Option<Vec<u8>> {
    let mut pixels: Vec<u8> = Vec::with_capacity(filtered.len());
    for (index, line) in filtered.chunks(row + 1).enumerate() {
        let (&filter, data) = line.split_first()?;
        let start = index * row;
        for column in 0..row {
            let left = if column >= 4 { pixels[start + column - 4] } else { 0 };
            let up = if index > 0 { pixels[start - row + column] } else { 0 };
            let up_left =
                if index > 0 && column >= 4 { pixels[start - row + column - 4] } else { 0 };
            let predicted = match filter {
                0 => 0,
                1 => left,
                2 => up,
                3 => u8::try_from((u16::from(left) + u16::from(up)) / 2).ok()?,
                4 => paeth(left, up, up_left),
                _ => return None,
            };
            pixels.push(data[column].wrapping_add(predicted));
        }
    }
    Some(pixels)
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
fn chunks(png: &[u8]) -> Option<impl Iterator<Item = ([u8; 4], &[u8])>> {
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
mod tests {
    use flate2::read::ZlibDecoder;

    use super::*;
    use crate::server::ipa::fixture::{ICON_RGBA, ICON_SIZE, cgbi_icon};

    /// The pixels of a PNG with unfiltered scanlines, as this module writes them.
    fn pixels(png: &[u8]) -> Vec<[u8; 4]> {
        let mut found = chunks(png).unwrap();
        let (kind, header) = found.next().unwrap();
        assert_eq!(&kind, b"IHDR");
        assert_eq!(header[8..13], [8, 6, 0, 0, 0]);
        let (kind, data) = found.next().unwrap();
        assert_eq!(&kind, b"IDAT");
        let mut scanlines = Vec::new();
        ZlibDecoder::new(data).read_to_end(&mut scanlines).unwrap();
        scanlines
            .chunks(1 + 4 * ICON_SIZE as usize)
            .flat_map(|line| {
                assert_eq!(line[0], 0);
                line[1..].chunks(4).map(|pixel| pixel.try_into().unwrap()).collect::<Vec<_>>()
            })
            .collect()
    }

    #[test]
    fn apples_png_becomes_a_standard_png() {
        let converted = standard_png(&cgbi_icon()).unwrap();
        assert!(converted.starts_with(SIGNATURE));
        assert!(chunks(&converted).unwrap().all(|(kind, _)| &kind != b"CgBI"));
        assert_eq!(pixels(&converted), ICON_RGBA);
        assert_eq!(width(&converted), Some(ICON_SIZE));
    }

    #[test]
    fn a_standard_png_is_kept_as_it_is() {
        let converted = standard_png(&cgbi_icon()).unwrap();
        assert_eq!(standard_png(&converted), Some(converted));
    }

    #[test]
    fn filters_are_reversed() {
        let row = 8;
        let pixels: Vec<u8> = (0..16u8).map(|value| value * 7).collect();
        let mut filtered = vec![1];
        for column in 0..row {
            let left = if column >= 4 { pixels[column - 4] } else { 0 };
            filtered.push(pixels[column].wrapping_sub(left));
        }
        filtered.push(2);
        for column in 0..row {
            filtered.push(pixels[row + column].wrapping_sub(pixels[column]));
        }
        assert_eq!(unfilter(&filtered, row), Some(pixels));
    }

    #[test]
    fn other_data_is_not_an_icon() {
        assert_eq!(standard_png(b"GIF89a"), None);
        let mut truncated = cgbi_icon();
        truncated.truncate(40);
        assert_eq!(standard_png(&truncated), None);
    }
}
