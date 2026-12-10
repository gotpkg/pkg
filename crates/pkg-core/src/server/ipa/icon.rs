//! App icons as the server's artwork.
//!
//! Xcode "optimizes" PNGs for iOS: a `CgBI` chunk comes first, the image data is raw deflate
//! without zlib's header and checksum, and pixels are BGRA with premultiplied alpha. Browsers and
//! image libraries cannot read that, so pkg decodes such an icon, like the asset catalog's, and
//! writes it as a standard PNG, halved until it fits the server's limit.

use std::borrow::Cow;
use std::io::Read;

use flate2::read::DeflateDecoder;

use super::png;

/// The largest icon read; an app icon is 1024 pixels square at most.
const MAX_SIDE: u32 = 2048;
/// The smallest artwork halving makes. The loose icon files pkg sends when it cannot read the
/// asset catalog are 120 to 180 pixels, so the catalog already shows icons this small.
const MIN_SIDE: u32 = 128;

/// An app icon, as pkg found it in the app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Icon {
    /// Pixels decoded from Xcode's optimized PNG or the asset catalog.
    Bitmap(Bitmap),
    /// A standard PNG the app carries, which pkg sends as it is.
    Png { width: u32, height: u32, png: Vec<u8> },
}

/// Rows of BGRA with premultiplied alpha, `width` pixels each, as both Apple's PNGs and its asset
/// catalogs store them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Bitmap {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

/// The icon as the server's artwork: a standard PNG, and its width and height in pixels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Artwork {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

impl Icon {
    /// The icon in `png`: decoded when it is Apple's CgBI form, kept as it is when it is a
    /// standard PNG. `None` for anything else, including interlaced or non-RGBA CgBI images.
    pub(crate) fn read(png: &[u8]) -> Option<Icon> {
        let mut found = png::chunks(png)?.peekable();
        if found.peek().is_some_and(|(kind, _)| kind != b"CgBI") {
            let (width, height) = png::size(png)?;
            return Some(Icon::Png { width, height, png: png.to_vec() });
        }
        let mut header = None;
        let mut deflated = Vec::new();
        for (kind, data) in found {
            match &kind {
                b"IHDR" => header = Some(data),
                b"IDAT" => deflated.extend_from_slice(data),
                _ => {}
            }
        }
        let header = header?;
        let side = |at: usize| header.get(at..at + 4)?.try_into().ok().map(u32::from_be_bytes);
        let (width, height) = (side(0)?, side(4)?);
        if header.get(8..13)? != png::RGBA || width > MAX_SIDE || height > MAX_SIDE {
            return None;
        }
        let row = width as usize * 4;
        let expected = (row + 1) * height as usize;
        let mut filtered = Vec::new();
        DeflateDecoder::new(&deflated[..])
            .take(u64::try_from(expected).ok()? + 1)
            .read_to_end(&mut filtered)
            .ok()?;
        if filtered.len() != expected {
            return None;
        }
        Bitmap::new(width, height, png::unfilter(&filtered, row, 4)?).map(Icon::Bitmap)
    }

    /// Its width in pixels, to choose the largest of several.
    pub(crate) fn width(&self) -> u32 {
        match self {
            Icon::Bitmap(bitmap) => bitmap.width,
            Icon::Png { width, .. } => *width,
        }
    }

    /// The icon as artwork of at most `limit` bytes: whole when its PNG fits, else halved until
    /// it fits, down to [`MIN_SIDE`] pixels on a side. A standard PNG the app carries is never
    /// resized. `Err` holds the smallest PNG made, which does not fit.
    pub(crate) fn artwork(&self, limit: u64) -> Result<Artwork, Artwork> {
        let fits = |artwork: Artwork| {
            if artwork.png.len() as u64 <= limit { Ok(artwork) } else { Err(artwork) }
        };
        let mut bitmap = match self {
            Icon::Bitmap(bitmap) => Cow::Borrowed(bitmap),
            Icon::Png { width, height, png } => {
                return fits(Artwork { png: png.clone(), width: *width, height: *height });
            }
        };
        loop {
            let artwork = fits(bitmap.encode());
            if artwork.is_ok() || bitmap.width / 2 < MIN_SIDE || bitmap.height / 2 < MIN_SIDE {
                return artwork;
            }
            bitmap = Cow::Owned(bitmap.halved());
        }
    }
}

impl Bitmap {
    /// `None` unless `pixels` holds exactly `width` by `height` pixels and each side is 1 to
    /// [`MAX_SIDE`] pixels.
    pub(crate) fn new(width: u32, height: u32, pixels: Vec<u8>) -> Option<Bitmap> {
        let sides = 1..=MAX_SIDE;
        let whole = pixels.len() == width as usize * height as usize * 4;
        (sides.contains(&width) && sides.contains(&height) && whole).then_some(Bitmap {
            width,
            height,
            pixels,
        })
    }

    pub(crate) fn width(&self) -> u32 {
        self.width
    }

    /// A standard PNG of the pixels, their alpha no longer premultiplied.
    fn encode(&self) -> Artwork {
        let rgba: Vec<u8> = self
            .pixels
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|pixel| straight_rgba([pixel[0], pixel[1], pixel[2], pixel[3]]))
            .collect();
        let png = png::encode(self.width, self.height, &rgba);
        Artwork { png, width: self.width, height: self.height }
    }

    /// Half the width and height, each pixel the average of a two-by-two block; an odd last row
    /// or column is dropped. Averaging premultiplied values weighs each color by its opacity, so
    /// transparent pixels do not darken the edges they border.
    fn halved(&self) -> Bitmap {
        let (width, height) = (self.width / 2, self.height / 2);
        let row = self.width as usize * 4;
        let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
        for rows in self.pixels.chunks_exact(2 * row) {
            let (top, bottom) = rows.split_at(row);
            for at in (0..width as usize * 8).step_by(8).flat_map(|start| start..start + 4) {
                let sum: u16 =
                    [top[at], top[at + 4], bottom[at], bottom[at + 4]].map(u16::from).iter().sum();
                pixels.push(u8::try_from((sum + 2) / 4).expect("an average of bytes is a byte"));
            }
        }
        Bitmap { width, height, pixels }
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::ipa::fixture::{ICON_BGRA, ICON_RGBA, ICON_SIZE, cgbi_icon, noisy_pixels};
    use crate::server::ipa::png::tests::decode;

    fn noisy(side: u32) -> Icon {
        Icon::Bitmap(Bitmap::new(side, side, noisy_pixels(side)).unwrap())
    }

    #[test]
    fn apples_png_is_decoded_and_written_as_a_standard_png() {
        let icon = Icon::read(&cgbi_icon()).unwrap();
        let bitmap = Bitmap::new(ICON_SIZE, ICON_SIZE, ICON_BGRA.concat()).unwrap();
        assert_eq!(icon, Icon::Bitmap(bitmap));
        let artwork = icon.artwork(u64::MAX).unwrap();
        assert!(png::chunks(&artwork.png).unwrap().all(|(kind, _)| &kind != b"CgBI"));
        assert_eq!(decode(&artwork.png).rgba, ICON_RGBA.concat());
        assert_eq!((artwork.width, artwork.height), (ICON_SIZE, ICON_SIZE));
    }

    #[test]
    fn a_standard_png_is_sent_as_it_is() {
        let png = Icon::read(&cgbi_icon()).unwrap().artwork(u64::MAX).unwrap().png;
        let icon = Icon::read(&png).unwrap();
        assert_eq!(icon.width(), ICON_SIZE);
        assert_eq!(icon.artwork(u64::MAX).unwrap().png, png);
        assert_eq!(icon.artwork(png.len() as u64 - 1).unwrap_err().png, png);
    }

    #[test]
    fn halving_averages_premultiplied_pixels() {
        // Opaque red beside transparency becomes half as opaque and stays fully red; the odd
        // last column is dropped.
        let (red, clear, blue) = ([0, 0, 255, 255], [0, 0, 0, 0], [255, 0, 0, 255]);
        let bitmap = Bitmap::new(3, 2, [red, clear, blue, red, clear, blue].concat()).unwrap();
        let halved = bitmap.halved();
        assert_eq!(halved, Bitmap { width: 1, height: 1, pixels: vec![0, 0, 128, 128] });
        assert_eq!(decode(&halved.encode().png).rgba, [255, 0, 0, 128]);
    }

    #[test]
    fn an_icon_too_large_for_the_limit_is_halved_until_it_fits() {
        let icon = noisy(1024);
        let artwork = icon.artwork(1_000_000).unwrap();
        assert_eq!((artwork.width, artwork.height), (512, 512));
        assert!(artwork.png.len() <= 1_000_000, "{} bytes", artwork.png.len());
        assert_eq!(decode(&artwork.png).rgba.len(), 512 * 512 * 4);
    }

    #[test]
    fn any_full_size_icon_fits_the_servers_default_limit_whole() {
        // Noise is the worst case: deflate cannot shrink it, with or without transparency.
        let translucent: Vec<u8> = noisy_pixels(1024)
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|pixel| {
                let alpha = pixel[0] ^ pixel[1];
                [pixel[0].min(alpha), pixel[1].min(alpha), pixel[2].min(alpha), alpha]
            })
            .collect();
        let translucent = Icon::Bitmap(Bitmap::new(1024, 1024, translucent).unwrap());
        for icon in [noisy(1024), translucent] {
            let artwork = icon.artwork(5 << 20).unwrap();
            assert_eq!((artwork.width, artwork.height), (1024, 1024));
        }
    }

    #[test]
    fn halving_stops_at_the_smallest_size() {
        let artwork = noisy(512).artwork(1_000).unwrap_err();
        assert_eq!((artwork.width, artwork.height), (MIN_SIDE, MIN_SIDE));
        assert!(artwork.png.len() > 1_000);
    }

    #[test]
    fn other_data_is_not_an_icon() {
        assert_eq!(Icon::read(b"GIF89a"), None);
        let mut truncated = cgbi_icon();
        truncated.truncate(40);
        assert_eq!(Icon::read(&truncated), None);
    }
}
