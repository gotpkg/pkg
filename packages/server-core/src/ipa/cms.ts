import { ServerError } from "../errors";
import { joinBytes } from "../streams/streams";
import { childrenOf, contentOf, DerError, type DerElement, hasContent, wholeElement } from "./der";

const signedDataOid = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];

function invalid(): ServerError {
    return new ServerError(
        "ipa.metadata-invalid",
        "embedded.mobileprovision is not a signed provisioning profile.",
    );
}

/**
 * The content a CMS SignedData envelope carries: for embedded.mobileprovision, the profile's
 * plist. The signature is not verified; the server does not replace Apple's validation.
 */
export function signedContent(der: Uint8Array): Uint8Array {
    try {
        return encapsulatedContent(der);
    } catch (error) {
        if (error instanceof DerError) throw invalid();
        throw error;
    }
}

function encapsulatedContent(der: Uint8Array): Uint8Array {
    const contentInfo = wholeElement(der, 0x30);
    const [contentType, explicit] = childrenOf(der, contentInfo, 0);
    if (!contentType || contentType.tag !== 0x06 || !hasContent(der, contentType, signedDataOid)) {
        throw invalid();
    }
    if (!explicit || explicit.tag !== 0xa0) throw invalid();
    const [signedData] = childrenOf(der, explicit, 1);
    if (!signedData || signedData.tag !== 0x30) throw invalid();
    const encapsulated = childrenOf(der, signedData, 2)[2];
    if (!encapsulated || encapsulated.tag !== 0x30) throw invalid();
    const wrapper = childrenOf(der, encapsulated, 3)[1];
    if (!wrapper || wrapper.tag !== 0xa0) throw invalid();
    const [octets] = childrenOf(der, wrapper, 4);
    if (!octets) throw invalid();
    return octetString(der, octets, 5);
}

/** OCTET STRING contents, joining the segments of a constructed (BER) one. */
function octetString(der: Uint8Array, node: DerElement, depth: number): Uint8Array {
    if (node.tag === 0x04) return contentOf(der, node);
    if (node.tag !== 0x24) throw invalid();
    const parts = childrenOf(der, node, depth).map(child => octetString(der, child, depth + 1));
    return joinBytes(
        parts,
        parts.reduce((sum, part) => sum + part.length, 0),
    );
}
