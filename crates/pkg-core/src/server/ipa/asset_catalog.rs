//! The app icon from the app's compiled asset catalog, `Assets.car`, where Xcode keeps the
//! 1024-pixel rendition. The loose icon PNGs beside it are 180 pixels at most, too few for
//! artwork that pkg shows at over a hundred points on a 3x screen.
//!
//! A catalog is a BOM store, but finding a rendition needs none of it: each one starts with a
//! `CTSI` header (stored as `ISTC`) that carries its size, pixel format and name, followed by
//! its data. The icon's pixels are BGRA with premultiplied alpha, in a `CELM` block (stored as
//! `MLEC`) that is either one stream or several `CBCK` chunks of rows (stored as `KCBC`).
//! Uncompressed and LZFSE-compressed blocks are read. LZFSE comes from macOS's Compression
//! library, so elsewhere a compressed icon is not read and the loose icon is used instead.

use crate::server::ipa::icon;

const HEADER: &[u8; 4] = b"ISTC";
const HEADER_LENGTH: usize = 184;
const BITMAP: &[u8; 4] = b"MLEC";
const CHUNK: &[u8; 4] = b"KCBC";
const UNCOMPRESSED: u32 = 0;
const LZFSE: u32 = 4;
/// Renditions of the other appearances; the icon pkg shows is the default one.
const OTHER_APPEARANCES: [&str; 3] = ["UIAppearanceDark", "ISAppearanceTintable", "Tinted"];

/// The largest default-appearance rendition of the icon named `icon_name` in `catalog`, as a
/// standard PNG, when one can be read.
pub(crate) fn icon(catalog: &[u8], icon_name: &str) -> Option<Vec<u8>> {
    renditions(catalog)
        .filter(|rendition| {
            rendition.width == rendition.height
                && rendition.name.starts_with(icon_name)
                && !OTHER_APPEARANCES.iter().any(|other| rendition.name.contains(other))
        })
        .filter_map(|rendition| {
            let pixels = pixels(rendition.data, rendition.width, rendition.height)?;
            icon::png_from_premultiplied_bgra(rendition.width, rendition.height, &pixels)
        })
        .max_by_key(|png| icon::width(png).unwrap_or(0))
}

struct Rendition<'a> {
    width: u32,
    height: u32,
    name: &'a str,
    data: &'a [u8],
}

/// Every BGRA rendition in `catalog` whose header and data lie within it.
fn renditions(catalog: &[u8]) -> impl Iterator<Item = Rendition<'_>> {
    let starts = catalog.windows(HEADER.len()).enumerate().filter(|(_, window)| window == HEADER);
    starts.filter_map(|(start, _)| {
        let header = catalog.get(start..start + HEADER_LENGTH)?;
        if word(header, 4)? != 1 || header.get(24..28)? != b"BGRA" {
            return None;
        }
        let name = header.get(40..168)?;
        let name = std::str::from_utf8(&name[..name.iter().position(|&byte| byte == 0)?]).ok()?;
        let attributes = usize::try_from(word(header, 168)?).ok()?;
        let length = usize::try_from(word(header, 180)?).ok()?;
        let data_start = start.checked_add(HEADER_LENGTH)?.checked_add(attributes)?;
        let data = catalog.get(data_start..data_start.checked_add(length)?)?;
        Some(Rendition { width: word(header, 12)?, height: word(header, 16)?, name, data })
    })
}

/// The rendition's rows of premultiplied BGRA, exactly `width` by `height` pixels.
fn pixels(data: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    if data.get(..4)? != BITMAP {
        return None;
    }
    let compression = word(data, 8)?;
    let row = usize::try_from(width).ok()?.checked_mul(4)?;
    let expected = row.checked_mul(usize::try_from(height).ok()?)?;
    let mut pixels = Vec::with_capacity(expected);
    if data.get(16..20)? == CHUNK {
        let mut rest = data.get(16..)?;
        for _ in 0..word(data, 12)? {
            if rest.get(..4)? != CHUNK {
                return None;
            }
            let rows = usize::try_from(word(rest, 12)?).ok()?;
            let length = usize::try_from(word(rest, 16)?).ok()?;
            let stream = rest.get(20..20usize.checked_add(length)?)?;
            pixels.extend(decode(compression, stream, rows.checked_mul(row)?)?);
            rest = rest.get(20 + length..)?;
        }
    } else {
        let length = usize::try_from(word(data, 12)?).ok()?;
        pixels.extend(decode(compression, data.get(16..16usize.checked_add(length)?)?, expected)?);
    }
    (pixels.len() == expected).then_some(pixels)
}

/// `stream` decompressed, when it is exactly `expected` bytes.
fn decode(compression: u32, stream: &[u8], expected: usize) -> Option<Vec<u8>> {
    match compression {
        UNCOMPRESSED => (stream.len() == expected).then(|| stream.to_vec()),
        LZFSE => lzfse::decode(stream, expected),
        _ => None,
    }
}

fn word(bytes: &[u8], at: usize) -> Option<u32> {
    bytes.get(at..at + 4)?.try_into().ok().map(u32::from_le_bytes)
}

#[cfg(target_os = "macos")]
mod lzfse {
    use std::ffi::c_void;

    /// `COMPRESSION_LZFSE` in `<compression.h>`.
    const ALGORITHM: u32 = 0x801;

    #[link(name = "compression")]
    unsafe extern "C" {
        fn compression_decode_buffer(
            destination: *mut u8,
            destination_size: usize,
            source: *const u8,
            source_size: usize,
            scratch: *mut c_void,
            algorithm: u32,
        ) -> usize;
    }

    /// `stream` decompressed, when it is exactly `expected` bytes.
    pub(super) fn decode(stream: &[u8], expected: usize) -> Option<Vec<u8>> {
        // One byte more than expected, so a longer result is told apart from an exact one.
        let mut output = vec![0; expected.checked_add(1)?];
        // SAFETY: both pointers come from live slices with the lengths passed beside them, the
        // library writes at most `output.len()` bytes, and a null scratch buffer asks it to
        // allocate its own.
        let written = unsafe {
            compression_decode_buffer(
                output.as_mut_ptr(),
                output.len(),
                stream.as_ptr(),
                stream.len(),
                std::ptr::null_mut(),
                ALGORITHM,
            )
        };
        (written == expected).then(|| {
            output.truncate(expected);
            output
        })
    }

    #[cfg(test)]
    pub(super) fn encode(bytes: &[u8]) -> Vec<u8> {
        #[link(name = "compression")]
        unsafe extern "C" {
            fn compression_encode_buffer(
                destination: *mut u8,
                destination_size: usize,
                source: *const u8,
                source_size: usize,
                scratch: *mut c_void,
                algorithm: u32,
            ) -> usize;
        }
        let mut output = vec![0; bytes.len() + 1024];
        // SAFETY: as in `decode`, the pointers and lengths come from live slices.
        let written = unsafe {
            compression_encode_buffer(
                output.as_mut_ptr(),
                output.len(),
                bytes.as_ptr(),
                bytes.len(),
                std::ptr::null_mut(),
                ALGORITHM,
            )
        };
        output.truncate(written);
        output
    }
}

#[cfg(not(target_os = "macos"))]
mod lzfse {
    pub(super) fn decode(_stream: &[u8], _expected: usize) -> Option<Vec<u8>> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A rendition as Xcode lays one out: header, no attributes, then the bitmap block.
    fn rendition(name: &str, side: u32, bitmap: &[u8]) -> Vec<u8> {
        let mut bytes = HEADER.to_vec();
        for value in [1, 0, side, side, 100] {
            bytes.extend(u32::to_le_bytes(value));
        }
        bytes.extend(b"BGRA");
        bytes.extend([0; 12]);
        let mut field = [0; 128];
        field[..name.len()].copy_from_slice(name.as_bytes());
        bytes.extend(field);
        for value in [0, 0, 0, u32::try_from(bitmap.len()).unwrap()] {
            bytes.extend(u32::to_le_bytes(value));
        }
        assert_eq!(bytes.len(), HEADER_LENGTH);
        bytes.extend(bitmap);
        bytes
    }

    fn block(compression: u32, chunks: &[(u32, &[u8])]) -> Vec<u8> {
        let mut bytes = BITMAP.to_vec();
        for value in [3, compression, u32::try_from(chunks.len()).unwrap()] {
            bytes.extend(u32::to_le_bytes(value));
        }
        for (rows, stream) in chunks {
            bytes.extend(CHUNK);
            for value in [0, 0, *rows, u32::try_from(stream.len()).unwrap()] {
                bytes.extend(u32::to_le_bytes(value));
            }
            bytes.extend(*stream);
        }
        bytes
    }

    /// Opaque premultiplied BGRA rows of one color each.
    fn rows(side: u32, colors: &[[u8; 4]]) -> Vec<u8> {
        colors.iter().flat_map(|color| color.repeat(usize::try_from(side).unwrap())).collect()
    }

    #[test]
    fn the_largest_default_icon_is_read_from_its_chunks() {
        let pixels = rows(2, &[[255, 0, 0, 255], [0, 0, 255, 255]]);
        let mut catalog = b"BOMStore and other records".to_vec();
        catalog.extend(rendition(
            "AppIcon1024x1024_UIAppearanceDark_1.png",
            2,
            &block(UNCOMPRESSED, &[(2, &rows(2, &[[1, 1, 1, 255], [1, 1, 1, 255]]))]),
        ));
        catalog.extend(rendition(
            "AppIcon1024x1024_UIAppearanceAny_1.png",
            2,
            &block(UNCOMPRESSED, &[(1, &pixels[..8]), (1, &pixels[8..])]),
        ));
        catalog.extend(rendition("Other1024x1024.png", 2, &block(UNCOMPRESSED, &[(2, &pixels)])));
        let png = icon(&catalog, "AppIcon").unwrap();
        assert_eq!(png, icon::png_from_premultiplied_bgra(2, 2, &pixels).unwrap());
    }

    #[test]
    fn a_rendition_whose_data_does_not_fit_is_skipped() {
        let mut short = rendition(
            "AppIcon60x60@3x.png",
            2,
            &block(UNCOMPRESSED, &[(2, &rows(2, &[[9, 9, 9, 255]]))]),
        );
        assert_eq!(icon(&short, "AppIcon"), None);
        short.truncate(HEADER_LENGTH + 10);
        assert_eq!(icon(&short, "AppIcon"), None);
        assert_eq!(icon(b"no catalog here", "AppIcon"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn lzfse_chunks_are_decompressed() {
        let pixels =
            rows(4, &[[0, 128, 255, 255], [10, 20, 30, 255], [0, 0, 0, 0], [5, 5, 5, 255]]);
        let first = lzfse::encode(&pixels[..32]);
        let second = lzfse::encode(&pixels[32..]);
        let catalog = rendition(
            "AppIcon1024x1024_UIAppearanceAny_1.png",
            4,
            &block(LZFSE, &[(2, &first), (2, &second)]),
        );
        let png = icon(&catalog, "AppIcon").unwrap();
        assert_eq!(png, icon::png_from_premultiplied_bgra(4, 4, &pixels).unwrap());
    }
}
