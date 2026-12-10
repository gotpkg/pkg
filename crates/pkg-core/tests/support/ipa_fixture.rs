//! Builds small signed-looking IPAs for tests: the structure Xcode exports, with a binary
//! `Info.plist`, a CMS-wrapped provisioning profile, a Mach-O executable whose code signature
//! carries entitlements, and an icon in Apple's CgBI PNG form.
//!
//! Shared by pkg-core's unit tests and pkg's process tests (`#[path]`), so both describe IPAs the
//! same way. Nothing here is cryptographically signed: Apple's verification is out of reach of a
//! portable test, which is why pkg reports it separately.

use std::io::{Cursor, Write};
use std::time::{Duration, SystemTime};

use flate2::Compression;
use flate2::write::DeflateEncoder;
use plist::{Dictionary, Value};
use zip::write::SimpleFileOptions;

/// The width and height of the fixture icon.
pub(crate) const ICON_SIZE: u32 = 2;

/// The fixture icon's pixels as Apple stores them: BGRA, alpha-premultiplied.
pub(crate) const ICON_BGRA: [[u8; 4]; 4] =
    [[0, 0, 255, 255], [0, 128, 0, 128], [255, 0, 0, 255], [0, 0, 0, 0]];

/// The same pixels as a standard PNG holds them: RGBA, not premultiplied.
pub(crate) const ICON_RGBA: [[u8; 4]; 4] =
    [[255, 0, 0, 255], [0, 255, 0, 128], [0, 0, 255, 255], [0, 0, 0, 0]];

#[derive(Clone, Debug)]
pub(crate) struct IpaFixture {
    pub(crate) bundle_id: String,
    pub(crate) name: String,
    pub(crate) version: String,
    pub(crate) build: String,
    pub(crate) minimum_os: String,
    pub(crate) team: String,
    pub(crate) expires: SystemTime,
    /// A development profile (`get-task-allow`); otherwise ad hoc.
    pub(crate) development: bool,
    pub(crate) devices: Vec<String>,
    /// Entitlements signed into the executable besides the application identifier and team.
    pub(crate) entitlements: Vec<(String, Value)>,
    pub(crate) signed: bool,
    pub(crate) simulator: bool,
    pub(crate) profile: bool,
    /// The app's icon file, `AppIcon60x60@2x.png`, as the IPA holds it.
    pub(crate) icon: Vec<u8>,
    /// App extensions in `PlugIns/`, each its name and bundle identifier, signed like the app.
    pub(crate) extensions: Vec<(String, String)>,
    /// Extra archive entries, by name, such as an unsafe path.
    pub(crate) extra: Vec<(String, Vec<u8>)>,
}

impl IpaFixture {
    /// Boxie 1.2 with this build number, development-signed for one device by team ABCDE12345,
    /// its profile valid for a year.
    pub(crate) fn new(build: &str) -> IpaFixture {
        IpaFixture {
            bundle_id: "com.example.boxie".into(),
            name: "Boxie".into(),
            version: "1.2".into(),
            build: build.into(),
            minimum_os: "17.0".into(),
            team: "ABCDE12345".into(),
            expires: SystemTime::now() + Duration::from_secs(365 * 24 * 60 * 60),
            development: true,
            devices: vec!["00008110-000A1B2C3D4E5F6A".into()],
            entitlements: Vec::new(),
            signed: true,
            simulator: false,
            profile: true,
            icon: cgbi_icon(),
            extensions: Vec::new(),
            extra: Vec::new(),
        }
    }

    /// Adds iCloud container entitlements, with `environment` when given.
    #[must_use]
    pub(crate) fn icloud(mut self, environment: Option<&str>) -> IpaFixture {
        self.entitlements.push((
            "com.apple.developer.icloud-container-identifiers".into(),
            Value::Array(vec![Value::String("iCloud.com.example.boxie".into())]),
        ));
        if let Some(environment) = environment {
            self.entitlements.push((
                "com.apple.developer.icloud-container-environment".into(),
                Value::String(environment.into()),
            ));
        }
        self
    }

    /// Adds the app extension `<name>.appex` with `bundle_id` to `PlugIns/`.
    #[must_use]
    pub(crate) fn extension(mut self, name: &str, bundle_id: &str) -> IpaFixture {
        self.extensions.push((name.into(), bundle_id.into()));
        self
    }

    /// The IPA: its executables are executable (0755), its other files 0644.
    pub(crate) fn bytes(&self) -> Vec<u8> {
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let mut add = |name: &str, bytes: &[u8], mode: u32| {
            let options = SimpleFileOptions::default().unix_permissions(mode);
            archive.start_file(name, options).expect("a zip entry");
            archive.write_all(bytes).expect("zip bytes");
        };
        self.add_bundle(&format!("Payload/{}.app/", self.name), &mut add);
        add(&format!("Payload/{}.app/AppIcon60x60@2x.png", self.name), &self.icon, 0o644);
        for (name, bundle_id) in &self.extensions {
            let extension =
                IpaFixture { name: name.clone(), bundle_id: bundle_id.clone(), ..self.clone() };
            extension
                .add_bundle(&format!("Payload/{}.app/PlugIns/{name}.appex/", self.name), &mut add);
        }
        for (name, bytes) in &self.extra {
            add(name, bytes, 0o644);
        }
        archive.finish().expect("a zip").into_inner()
    }

    /// A bundle's `Info.plist`, profile, executable, and signature at `directory`.
    fn add_bundle(&self, directory: &str, add: &mut impl FnMut(&str, &[u8], u32)) {
        add(&format!("{directory}Info.plist"), &self.info_plist(), 0o644);
        if self.profile {
            add(
                &format!("{directory}embedded.mobileprovision"),
                &cms(&self.profile_plist()),
                0o644,
            );
        }
        add(&format!("{directory}{}", self.name), &self.executable(), 0o755);
        if self.signed {
            add(&format!("{directory}_CodeSignature/CodeResources"), b"<plist/>", 0o644);
        }
    }

    pub(crate) fn write(&self, path: &std::path::Path) {
        std::fs::write(path, self.bytes()).expect("the IPA");
    }

    /// The archived app's `Info.plist`, in XML, as a fake `xcodebuild archive` writes it.
    pub(crate) fn info_plist_xml(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        Value::Dictionary(self.info()).to_writer_xml(&mut bytes).expect("XML");
        bytes
    }

    /// The executable with its signed entitlements, as a fake `xcodebuild archive` writes it.
    pub(crate) fn executable(&self) -> Vec<u8> {
        if self.signed { macho_with_entitlements(&self.signed_entitlements()) } else { macho(None) }
    }

    fn info(&self) -> Dictionary {
        let mut info = Dictionary::new();
        let mut put = |key: &str, value: Value| {
            info.insert(key.into(), value);
        };
        put("CFBundleIdentifier", Value::String(self.bundle_id.clone()));
        put("CFBundleName", Value::String(self.name.clone()));
        put("CFBundleDisplayName", Value::String(self.name.clone()));
        put("CFBundleExecutable", Value::String(self.name.clone()));
        put("CFBundleShortVersionString", Value::String(self.version.clone()));
        put("CFBundleVersion", Value::String(self.build.clone()));
        put("MinimumOSVersion", Value::String(self.minimum_os.clone()));
        put("UIDeviceFamily", Value::Array(vec![Value::Integer(1.into())]));
        let platform = if self.simulator { "iPhoneSimulator" } else { "iPhoneOS" };
        put("CFBundleSupportedPlatforms", Value::Array(vec![Value::String(platform.into())]));
        let mut primary = Dictionary::new();
        primary.insert(
            "CFBundleIconFiles".into(),
            Value::Array(vec![Value::String("AppIcon60x60".into())]),
        );
        let mut icons = Dictionary::new();
        icons.insert("CFBundlePrimaryIcon".into(), Value::Dictionary(primary));
        put("CFBundleIcons", Value::Dictionary(icons));
        info
    }

    fn info_plist(&self) -> Vec<u8> {
        let mut bytes = Vec::new();
        Value::Dictionary(self.info()).to_writer_binary(&mut bytes).expect("a binary plist");
        bytes
    }

    fn signed_entitlements(&self) -> Dictionary {
        let mut entitlements = Dictionary::new();
        entitlements.insert(
            "application-identifier".into(),
            Value::String(format!("{}.{}", self.team, self.bundle_id)),
        );
        entitlements
            .insert("com.apple.developer.team-identifier".into(), Value::String(self.team.clone()));
        entitlements.insert("get-task-allow".into(), Value::Boolean(self.development));
        for (key, value) in &self.entitlements {
            entitlements.insert(key.clone(), value.clone());
        }
        entitlements
    }

    fn profile_plist(&self) -> Vec<u8> {
        let mut profile = Dictionary::new();
        profile.insert("Name".into(), Value::String(format!("{} Development", self.name)));
        profile
            .insert("TeamIdentifier".into(), Value::Array(vec![Value::String(self.team.clone())]));
        profile.insert("ExpirationDate".into(), Value::Date(self.expires.into()));
        // App Store profiles list no devices; an empty `devices` writes one of those.
        if !self.devices.is_empty() {
            profile.insert(
                "ProvisionedDevices".into(),
                Value::Array(self.devices.iter().cloned().map(Value::String).collect()),
            );
        }
        profile.insert("Entitlements".into(), Value::Dictionary(self.signed_entitlements()));
        let mut bytes = Vec::new();
        Value::Dictionary(profile).to_writer_xml(&mut bytes).expect("XML");
        bytes
    }
}

/// `content` as the eContent of a CMS SignedData with no signers: the shape of a provisioning
/// profile, without Apple's signature.
pub(crate) fn cms(content: &[u8]) -> Vec<u8> {
    const SIGNED_DATA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];
    const DATA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01];
    let encapsulated = der(0x30, &[der(0x06, DATA), der(0xa0, &der(0x04, content))].concat());
    let signed =
        der(0x30, &[der(0x02, &[1]), der(0x31, &[]), encapsulated, der(0x31, &[])].concat());
    der(0x30, &[der(0x06, SIGNED_DATA), der(0xa0, &signed)].concat())
}

fn der(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut bytes = vec![tag];
    let length = content.len();
    if length < 0x80 {
        bytes.push(u8::try_from(length).expect("short"));
    } else {
        let length_bytes: Vec<u8> =
            length.to_be_bytes().into_iter().skip_while(|byte| *byte == 0).collect();
        bytes.push(0x80 | u8::try_from(length_bytes.len()).expect("a length of lengths"));
        bytes.extend(length_bytes);
    }
    bytes.extend_from_slice(content);
    bytes
}

/// An arm64 Mach-O executable whose code signature holds `entitlements` as XML.
pub(crate) fn macho_with_entitlements(entitlements: &Dictionary) -> Vec<u8> {
    let mut xml = Vec::new();
    Value::Dictionary(entitlements.clone()).to_writer_xml(&mut xml).expect("XML");
    macho(Some(&xml))
}

fn macho(entitlements: Option<&[u8]>) -> Vec<u8> {
    let be = |value: usize| u32::try_from(value).expect("small").to_be_bytes();
    let le = |value: u32| value.to_le_bytes();
    let mut bytes = Vec::new();
    let commands = if entitlements.is_some() { 1 } else { 0 };
    for word in [0xfeed_facf, 0x0100_000c, 0, 2, commands, commands * 16, 0, 0] {
        bytes.extend(le(word));
    }
    if let Some(xml) = entitlements {
        let blob = [&0xfade_7171_u32.to_be_bytes()[..], &be(8 + xml.len()), xml].concat();
        let superblob = [
            &0xfade_0cc0_u32.to_be_bytes()[..],
            &be(20 + blob.len()),
            &be(1),
            &be(5),
            &be(20),
            &blob,
        ]
        .concat();
        let offset = u32::try_from(bytes.len() + 16 + 64).expect("small");
        let size = u32::try_from(superblob.len()).expect("small");
        for word in [0x1d, 16, offset, size] {
            bytes.extend(le(word));
        }
        bytes.extend([0xd4; 64]);
        bytes.extend(superblob);
    }
    bytes
}

/// A 2×2 PNG as Xcode optimizes it for iOS: a `CgBI` chunk first, raw deflate without a zlib
/// header, and premultiplied BGRA pixels.
pub(crate) fn cgbi_icon() -> Vec<u8> {
    cgbi_png(ICON_SIZE, &ICON_BGRA.concat())
}

/// A `side`-pixel square icon in Apple's CgBI form of opaque noise, which deflate cannot
/// shrink: as a standard PNG it takes three bytes and more a pixel.
pub(crate) fn noisy_icon(side: u32) -> Vec<u8> {
    cgbi_png(side, &noisy_pixels(side))
}

/// `side` by `side` opaque BGRA pixels of pseudorandom colors, the same on every run.
pub(crate) fn noisy_pixels(side: u32) -> Vec<u8> {
    let count = side as usize * side as usize;
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    let mut pixels = Vec::with_capacity(count * 4);
    for _ in 0..count {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let [blue, green, red, ..] = state.to_le_bytes();
        pixels.extend([blue, green, red, 255]);
    }
    pixels
}

/// A square PNG of premultiplied BGRA `pixels` in Apple's CgBI form.
fn cgbi_png(side: u32, pixels: &[u8]) -> Vec<u8> {
    let mut scanlines = Vec::new();
    for row in pixels.chunks(side as usize * 4) {
        scanlines.push(0);
        scanlines.extend(row);
    }
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&scanlines).expect("deflate");
    let deflated = encoder.finish().expect("deflate");
    let mut header = Vec::new();
    header.extend(side.to_be_bytes());
    header.extend(side.to_be_bytes());
    header.extend([8, 6, 0, 0, 0]);
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    for (kind, data) in [
        (*b"CgBI", vec![0x50, 0x00, 0x20, 0x02]),
        (*b"IHDR", header),
        (*b"IDAT", deflated),
        (*b"IEND", Vec::new()),
    ] {
        png.extend(u32::try_from(data.len()).expect("small").to_be_bytes());
        let mut checked = kind.to_vec();
        checked.extend(&data);
        png.extend(&checked);
        png.extend(crc32fast::hash(&checked).to_be_bytes());
    }
    png
}
