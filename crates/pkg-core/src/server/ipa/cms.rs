//! The content of a CMS `SignedData` (RFC 5652), which is how a provisioning profile wraps its
//! property list. Only the structure is read: checking Apple's signature is `security cms`'s job.

/// The encapsulated content of a DER or BER `ContentInfo` holding `SignedData`.
pub(crate) fn signed_content(bytes: &[u8]) -> Option<Vec<u8>> {
    let (info, _) = element(bytes)?;
    let mut fields = Elements(info.content);
    let content_type = fields.next()?;
    if content_type.tag != 0x06 || content_type.content != SIGNED_DATA {
        return None;
    }
    let wrapper = fields.next()?;
    let (signed_data, _) = element(wrapper.content)?;
    let mut fields = Elements(signed_data.content);
    let _version = fields.next()?;
    let _digest_algorithms = fields.next()?;
    let encapsulated = fields.next()?;
    let mut fields = Elements(encapsulated.content);
    let _content_type = fields.next()?;
    let explicit = fields.next()?;
    let (octets, _) = element(explicit.content)?;
    octet_string(&octets)
}

const SIGNED_DATA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];

struct Element<'a> {
    tag: u8,
    content: &'a [u8],
}

/// Primitive or constructed (segmented) `OCTET STRING` content.
fn octet_string(element: &Element<'_>) -> Option<Vec<u8>> {
    match element.tag {
        0x04 => Some(element.content.to_vec()),
        0x24 => {
            let mut joined = Vec::new();
            for segment in Elements(element.content) {
                joined.extend(octet_string(&segment)?);
            }
            Some(joined)
        }
        _ => None,
    }
}

struct Elements<'a>(&'a [u8]);

impl<'a> Iterator for Elements<'a> {
    type Item = Element<'a>;

    fn next(&mut self) -> Option<Element<'a>> {
        if self.0.is_empty() || self.0.starts_with(&[0, 0]) {
            return None;
        }
        let (element, rest) = element(self.0)?;
        self.0 = rest;
        Some(element)
    }
}

/// How deeply indefinite-length elements may nest; a profile needs a handful.
const MAX_DEPTH: u8 = 16;

/// One element and what follows it. Indefinite lengths (BER) end at the matching end-of-contents.
fn element(bytes: &[u8]) -> Option<(Element<'_>, &[u8])> {
    element_at(bytes, 0)
}

fn element_at(bytes: &[u8], depth: u8) -> Option<(Element<'_>, &[u8])> {
    if depth > MAX_DEPTH {
        return None;
    }
    let (&tag, rest) = bytes.split_first()?;
    if tag & 0x1f == 0x1f {
        return None;
    }
    let (&first, rest) = rest.split_first()?;
    if first == 0x80 {
        let length = indefinite_length(rest, depth + 1)?;
        let content = rest.get(..length)?;
        return Some((Element { tag, content }, rest.get(length + 2..)?));
    }
    let (length, rest) = if first & 0x80 == 0 {
        (usize::from(first), rest)
    } else {
        let count = usize::from(first & 0x7f);
        if count == 0 || count > std::mem::size_of::<usize>() {
            return None;
        }
        let digits = rest.get(..count)?;
        let length =
            digits.iter().fold(0usize, |length, digit| (length << 8) | usize::from(*digit));
        (length, &rest[count..])
    };
    let content = rest.get(..length)?;
    Some((Element { tag, content }, &rest[length..]))
}

/// The length of indefinite-length content: up to the end-of-contents marker at this level.
fn indefinite_length(bytes: &[u8], depth: u8) -> Option<usize> {
    let mut offset = 0;
    loop {
        let rest = bytes.get(offset..)?;
        if rest.starts_with(&[0, 0]) {
            return Some(offset);
        }
        let (_, after) = element_at(rest, depth)?;
        offset = bytes.len() - after.len();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_profile_inside_signed_data() {
        let plist = b"<plist><dict/></plist>".repeat(20);
        assert_eq!(signed_content(&crate::server::ipa::fixture::cms(&plist)), Some(plist));
    }

    #[test]
    fn reads_segmented_content_with_indefinite_lengths() {
        const DATA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01];
        let tlv = |tag: u8, content: &[u8]| {
            [&[tag, u8::try_from(content.len()).unwrap()][..], content].concat()
        };
        let indefinite = |tag: u8, content: &[u8]| [&[tag, 0x80][..], content, &[0, 0]].concat();
        let octets = indefinite(0x24, &[tlv(0x04, b"<pl"), tlv(0x04, b"ist/>")].concat());
        let encapsulated = indefinite(0x30, &[tlv(0x06, DATA), indefinite(0xa0, &octets)].concat());
        let signed = indefinite(
            0x30,
            &[tlv(0x02, &[1]), tlv(0x31, &[]), encapsulated, tlv(0x31, &[])].concat(),
        );
        let info = indefinite(0x30, &[tlv(0x06, SIGNED_DATA), indefinite(0xa0, &signed)].concat());
        assert_eq!(signed_content(&info).as_deref(), Some(&b"<plist/>"[..]));
    }

    #[test]
    fn deeply_nested_input_is_refused_rather_than_followed() {
        let mut bytes = [0x30, 0x80].repeat(100_000);
        bytes.extend([0, 0].repeat(100_000));
        assert_eq!(signed_content(&bytes), None);
    }

    #[test]
    fn anything_else_is_not_a_profile() {
        assert_eq!(signed_content(b"<plist/>"), None);
        assert_eq!(signed_content(&[0x30, 0x82, 0xff]), None);
        assert_eq!(signed_content(&[]), None);
    }
}
