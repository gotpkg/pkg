//! The entitlements signed into a Mach-O executable: the XML blob in its code signature.
//!
//! The executable is read once, front to back, without being held in memory: the load commands
//! locate the code signature, and everything before it is skipped.

use std::io::{self, Read};

/// What the code signature says.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Signature {
    /// No `LC_CODE_SIGNATURE`: the executable is not signed.
    Unsigned,
    /// Signed, with these entitlements as an XML property list; empty when it has none.
    Signed(Vec<u8>),
}

const FAT_MAGIC: u32 = 0xcafe_babe;
const FAT_MAGIC_64: u32 = 0xcafe_babf;
const MH_MAGIC_64: u32 = 0xfeed_facf;
const CPU_TYPE_ARM64: u32 = 0x0100_000c;
const LC_CODE_SIGNATURE: u32 = 0x1d;
const SUPERBLOB_MAGIC: u32 = 0xfade_0cc0;
const ENTITLEMENTS_MAGIC: u32 = 0xfade_7171;
const ENTITLEMENTS_SLOT: u32 = 5;
/// Bounds for what is read into memory: load commands and the code signature.
const MAX_LOAD_COMMANDS: u32 = 1 << 20;
const MAX_SIGNATURE: u32 = 16 << 20;

/// Reads the arm64 slice of a universal executable, or the only one of a thin 64-bit one.
///
/// # Errors
///
/// `InvalidData` when the bytes are not a 64-bit Mach-O executable or its signature is
/// malformed; read errors as they come.
pub(crate) fn signature(reader: impl Read) -> io::Result<Signature> {
    let mut reader = Counted { inner: reader, position: 0 };
    let magic = reader.u32_be()?;
    let slice_start = match magic {
        FAT_MAGIC | FAT_MAGIC_64 => {
            let count = reader.u32_be()?;
            let mut chosen = None;
            for _ in 0..count.min(32) {
                let cpu = reader.u32_be()?;
                let _subtype = reader.u32_be()?;
                let offset = if magic == FAT_MAGIC_64 {
                    let offset = reader.u64_be()?;
                    let _size = reader.u64_be()?;
                    let _align = reader.u32_be()?;
                    let _reserved = reader.u32_be()?;
                    offset
                } else {
                    let offset = u64::from(reader.u32_be()?);
                    let _size = reader.u32_be()?;
                    let _align = reader.u32_be()?;
                    offset
                };
                if chosen.is_none() || cpu == CPU_TYPE_ARM64 {
                    chosen = Some(offset);
                }
            }
            let offset = chosen.ok_or_else(|| invalid("a universal binary without slices"))?;
            reader.skip_to(offset)?;
            if reader.u32_le()? != MH_MAGIC_64 {
                return Err(invalid("not a 64-bit Mach-O executable"));
            }
            offset
        }
        _ if magic.swap_bytes() == MH_MAGIC_64 => 0,
        _ => return Err(invalid("not a Mach-O executable")),
    };
    let _cpu = reader.u32_le()?;
    let _subtype = reader.u32_le()?;
    let _file_type = reader.u32_le()?;
    let command_count = reader.u32_le()?;
    let commands_size = reader.u32_le()?;
    let _flags = reader.u32_le()?;
    let _reserved = reader.u32_le()?;
    if commands_size > MAX_LOAD_COMMANDS {
        return Err(invalid("its load commands are implausibly large"));
    }
    let commands = reader.bytes(commands_size)?;
    let Some((offset, size)) = code_signature(&commands, command_count)? else {
        return Ok(Signature::Unsigned);
    };
    if size > MAX_SIGNATURE {
        return Err(invalid("its code signature is implausibly large"));
    }
    reader.skip_to(slice_start + u64::from(offset))?;
    let blob = reader.bytes(size)?;
    Ok(Signature::Signed(entitlements(&blob)?))
}

/// `LC_CODE_SIGNATURE`'s data offset and size, when the executable has one.
fn code_signature(commands: &[u8], count: u32) -> io::Result<Option<(u32, u32)>> {
    let mut at = 0usize;
    for _ in 0..count {
        let command = le(commands, at)?;
        let size = usize::try_from(le(commands, at + 4)?).map_err(|_| invalid("a load command"))?;
        if size < 8 {
            return Err(invalid("a load command shorter than its header"));
        }
        if command == LC_CODE_SIGNATURE {
            return Ok(Some((le(commands, at + 8)?, le(commands, at + 12)?)));
        }
        at = at.checked_add(size).ok_or_else(|| invalid("a load command"))?;
    }
    Ok(None)
}

/// The entitlements blob of a code-signature superblob, as XML; empty without one.
fn entitlements(superblob: &[u8]) -> io::Result<Vec<u8>> {
    if be(superblob, 0)? != SUPERBLOB_MAGIC {
        return Err(invalid("a code signature that is not a superblob"));
    }
    let count = be(superblob, 8)?;
    for index in 0..count.min(64) {
        let entry = 12 + usize::try_from(index).map_err(|_| invalid("an index"))? * 8;
        if be(superblob, entry)? != ENTITLEMENTS_SLOT {
            continue;
        }
        let offset =
            usize::try_from(be(superblob, entry + 4)?).map_err(|_| invalid("an offset"))?;
        if be(superblob, offset)? != ENTITLEMENTS_MAGIC {
            return Err(invalid("an entitlements slot without entitlements"));
        }
        let length =
            usize::try_from(be(superblob, offset + 4)?).map_err(|_| invalid("a length"))?;
        let end = offset.checked_add(length).filter(|end| *end <= superblob.len() && length >= 8);
        let end = end.ok_or_else(|| invalid("entitlements past the end of the signature"))?;
        return Ok(superblob[offset + 8..end].to_vec());
    }
    Ok(Vec::new())
}

fn word(bytes: &[u8], at: usize) -> io::Result<[u8; 4]> {
    bytes
        .get(at..at + 4)
        .and_then(|slice| slice.try_into().ok())
        .ok_or_else(|| invalid("a structure past the end of its data"))
}

fn le(bytes: &[u8], at: usize) -> io::Result<u32> {
    word(bytes, at).map(u32::from_le_bytes)
}

fn be(bytes: &[u8], at: usize) -> io::Result<u32> {
    word(bytes, at).map(u32::from_be_bytes)
}

fn invalid(problem: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("the executable has {problem}"))
}

/// A reader that knows how far it has read, so it can skip forward to an absolute offset.
struct Counted<R> {
    inner: R,
    position: u64,
}

impl<R: Read> Counted<R> {
    fn bytes(&mut self, count: u32) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        (&mut self.inner).take(u64::from(count)).read_to_end(&mut bytes)?;
        if bytes.len() != usize::try_from(count).map_err(|_| invalid("a size"))? {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        self.position += u64::from(count);
        Ok(bytes)
    }

    fn array<const N: usize>(&mut self) -> io::Result<[u8; N]> {
        let mut bytes = [0; N];
        self.inner.read_exact(&mut bytes)?;
        self.position += N as u64;
        Ok(bytes)
    }

    fn u32_be(&mut self) -> io::Result<u32> {
        self.array().map(u32::from_be_bytes)
    }

    fn u32_le(&mut self) -> io::Result<u32> {
        self.array().map(u32::from_le_bytes)
    }

    fn u64_be(&mut self) -> io::Result<u64> {
        self.array().map(u64::from_be_bytes)
    }

    fn skip_to(&mut self, offset: u64) -> io::Result<()> {
        let distance =
            offset.checked_sub(self.position).ok_or_else(|| invalid("structures out of order"))?;
        let skipped = io::copy(&mut (&mut self.inner).take(distance), &mut io::sink())?;
        if skipped != distance {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        self.position = offset;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use plist::{Dictionary, Value};

    use super::*;
    use crate::server::ipa::fixture::macho_with_entitlements;

    fn entitlements() -> Dictionary {
        let mut entitlements = Dictionary::new();
        entitlements.insert("aps-environment".into(), Value::String("development".into()));
        entitlements
    }

    fn xml(found: Signature) -> Dictionary {
        let Signature::Signed(xml) = found else { panic!("unsigned") };
        Value::from_reader_xml(&xml[..]).unwrap().into_dictionary().unwrap()
    }

    #[test]
    fn reads_a_thin_executables_entitlements() {
        let executable = macho_with_entitlements(&entitlements());
        assert_eq!(xml(signature(&executable[..]).unwrap()), entitlements());
    }

    #[test]
    fn reads_the_arm64_slice_of_a_universal_executable() {
        let slice = macho_with_entitlements(&entitlements());
        let other = vec![0u8; 64];
        let mut fat = Vec::new();
        for word in [FAT_MAGIC, 2] {
            fat.extend(word.to_be_bytes());
        }
        let other_offset = 4096u32;
        let arm_offset = other_offset + 4096;
        for (cpu, offset, size) in
            [(0x0100_0007u32, other_offset, other.len()), (CPU_TYPE_ARM64, arm_offset, slice.len())]
        {
            for word in [cpu, 0, offset, u32::try_from(size).unwrap(), 14] {
                fat.extend(word.to_be_bytes());
            }
        }
        fat.resize(other_offset as usize, 0);
        fat.extend(&other);
        fat.resize(arm_offset as usize, 0);
        fat.extend(&slice);
        assert_eq!(xml(signature(&fat[..]).unwrap()), entitlements());
    }

    #[test]
    fn an_executable_without_a_code_signature_is_unsigned() {
        let mut header = Vec::new();
        for word in [MH_MAGIC_64, CPU_TYPE_ARM64, 0, 2, 0, 0, 0, 0] {
            header.extend(word.to_le_bytes());
        }
        assert_eq!(signature(&header[..]).unwrap(), Signature::Unsigned);
    }

    #[test]
    fn anything_else_is_invalid() {
        assert!(signature(&b"#!/bin/sh\necho hi\n"[..]).is_err());
        let mut truncated = macho_with_entitlements(&entitlements());
        truncated.truncate(truncated.len() - 10);
        assert!(signature(&truncated[..]).is_err());
    }
}
