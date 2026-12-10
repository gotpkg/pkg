import { base64ToBytes } from "../encoding";
import {
    der,
    type DerNode,
    derChildren,
    derNode,
    derOid,
    derSequence,
    derSetOf,
    derTime,
    derTlv,
    derUnsigned,
} from "./der";

export interface ProfileSigning {
    /** PEM certificates, the signing certificate first. */
    readonly certificateChain: string;
    /** PEM (PKCS #8). */
    readonly privateKey: string;
}

interface SigningKey {
    /** The SignerInfo's signatureAlgorithm. */
    readonly algorithm: Uint8Array;
    sign(data: Uint8Array): Promise<Uint8Array>;
}

const oid = {
    data: "1.2.840.113549.1.7.1",
    signedData: "1.2.840.113549.1.7.2",
    contentType: "1.2.840.113549.1.9.3",
    messageDigest: "1.2.840.113549.1.9.4",
    signingTime: "1.2.840.113549.1.9.5",
    sha256: "2.16.840.1.101.3.4.2.1",
    rsaEncryption: "1.2.840.113549.1.1.1",
    ecPublicKey: "1.2.840.10045.2.1",
    prime256v1: "1.2.840.10045.3.1.7",
    ecdsaWithSha256: "1.2.840.10045.4.3.2",
};

const derNull = Uint8Array.of(0x05, 0x00);

/**
 * CMS signed data (RFC 5652) around `content`, as iOS expects a signed configuration profile:
 * the content attached, the certificate chain included, and one signer, identified by the issuer
 * and serial number of the chain's first certificate, signing the content type, the content's
 * SHA-256 and the signing time with an RSA (PKCS #1 v1.5) or ECDSA P-256 key.
 */
export async function signProfile(
    content: Uint8Array,
    signing: ProfileSigning,
    signedAt: Date,
): Promise<Uint8Array> {
    const certificates = pemBlocks(signing.certificateChain, "CERTIFICATE");
    const [signer] = certificates;
    const [privateKey] = pemBlocks(signing.privateKey, "PRIVATE KEY");
    if (!signer || !privateKey) {
        throw new Error("The profile-signing certificate chain or key holds no PEM block.");
    }
    const key = await importSigningKey(privateKey);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", content.slice()));
    const attributes = signedAttributes(digest, signedAt);
    const signerInfo = derSequence(
        derUnsigned(Uint8Array.of(1)),
        issuerAndSerialNumber(signer),
        derSequence(derOid(oid.sha256)),
        implicitlyTagged(attributes, 0xa0),
        key.algorithm,
        der(0x04, await key.sign(attributes)),
    );
    const signedData = derSequence(
        derUnsigned(Uint8Array.of(1)),
        derSetOf([derSequence(derOid(oid.sha256))]),
        derSequence(derOid(oid.data), der(0xa0, der(0x04, content))),
        der(0xa0, ...certificates),
        derSetOf([signerInfo]),
    );
    return derSequence(derOid(oid.signedData), der(0xa0, signedData));
}

/** The signed attributes as the signature covers them: a DER SET OF. */
function signedAttributes(digest: Uint8Array, signedAt: Date): Uint8Array {
    const attribute = (type: string, value: Uint8Array) =>
        derSequence(derOid(type), derSetOf([value]));
    return derSetOf([
        attribute(oid.contentType, derOid(oid.data)),
        attribute(oid.signingTime, derTime(signedAt)),
        attribute(oid.messageDigest, der(0x04, digest)),
    ]);
}

/** The same element under another tag, as an IMPLICIT tag encodes it. */
function implicitlyTagged(element: Uint8Array, tag: number): Uint8Array {
    const tagged = element.slice();
    tagged[0] = tag;
    return tagged;
}

/** The issuer Name and serialNumber of a certificate's TBSCertificate, as they are encoded. */
function issuerAndSerialNumber(certificate: Uint8Array): Uint8Array {
    const [tbs] = derChildren(certificate, derNode(certificate));
    if (!tbs) throw new Error("The profile-signing certificate is not a certificate.");
    const fields = derChildren(certificate, tbs);
    const [serial, , issuer] = fields[0]?.tag === 0xa0 ? fields.slice(1) : fields;
    if (serial?.tag !== 0x02 || issuer?.tag !== 0x30) {
        throw new Error("The profile-signing certificate is not a certificate.");
    }
    return derSequence(derTlv(certificate, issuer), derTlv(certificate, serial));
}

async function importSigningKey(pkcs8: Uint8Array): Promise<SigningKey> {
    const [, algorithm] = derChildren(pkcs8, derNode(pkcs8));
    const [type, parameters] = algorithm ? derChildren(pkcs8, algorithm) : [];
    const is = (node: DerNode | undefined, dotted: string) =>
        node !== undefined && sameBytes(derTlv(pkcs8, node), derOid(dotted));
    if (is(type, oid.rsaEncryption)) return rsaKey(pkcs8);
    if (is(type, oid.ecPublicKey) && is(parameters, oid.prime256v1)) return p256Key(pkcs8);
    throw new Error("The profile-signing key must be an RSA or ECDSA P-256 key in PKCS #8.");
}

async function rsaKey(pkcs8: Uint8Array): Promise<SigningKey> {
    const usage = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("pkcs8", pkcs8.slice(), usage, false, ["sign"]);
    return {
        algorithm: derSequence(derOid(oid.rsaEncryption), derNull),
        sign: async data => new Uint8Array(await crypto.subtle.sign(usage, key, data.slice())),
    };
}

async function p256Key(pkcs8: Uint8Array): Promise<SigningKey> {
    const curve = { name: "ECDSA", namedCurve: "P-256" };
    const key = await crypto.subtle.importKey("pkcs8", pkcs8.slice(), curve, false, ["sign"]);
    return {
        algorithm: derSequence(derOid(oid.ecdsaWithSha256)),
        async sign(data) {
            const usage = { name: "ECDSA", hash: "SHA-256" };
            const raw = await crypto.subtle.sign(usage, key, data.slice());
            return ecdsaSignature(new Uint8Array(raw));
        },
    };
}

/** Web Crypto's ECDSA signature, r and s side by side, as CMS's ECDSA-Sig-Value. */
function ecdsaSignature(raw: Uint8Array): Uint8Array {
    const half = raw.length / 2;
    return derSequence(derUnsigned(raw.subarray(0, half)), derUnsigned(raw.subarray(half)));
}

/** The DER of every PEM block with this label, in order. */
function pemBlocks(pem: string, label: string): Uint8Array[] {
    const pattern = new RegExp(`-----BEGIN ${label}-----([^-]*)-----END ${label}-----`, "g");
    return [...pem.matchAll(pattern)].map(([, body = ""]) => {
        const bytes = base64ToBytes(body.replaceAll(/\s/g, ""));
        if (!bytes) throw new Error(`A ${label} PEM block is not base64.`);
        return bytes;
    });
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
    return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
