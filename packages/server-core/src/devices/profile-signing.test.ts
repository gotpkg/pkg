import { createHash, verify, X509Certificate } from "node:crypto";

import { describe, expect, it } from "vitest";

import { signedContent } from "../ipa/cms";
import {
    profileSigningEcCertificate,
    profileSigningEcKey,
    profileSigningRsaCertificate,
    profileSigningRsaKey,
    profileSigningCa,
} from "../testing/fixtures/profile-signing";
import { type DerNode, derChildren, derContent, derNode, derTlv } from "./der";
import { signProfile } from "./profile-signing";

const signedAt = new Date("2026-12-08T12:00:00.000Z");
const content = new TextEncoder().encode('<plist version="1.0"><dict/></plist>');

const oids = {
    contentType: "06092a864886f70d010903",
    messageDigest: "06092a864886f70d010904",
    signingTime: "06092a864886f70d010905",
    data: "06092a864886f70d010701",
};

function pemDer(pem: string): Uint8Array {
    return new Uint8Array(new X509Certificate(pem).raw);
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** The parts of the only SignerInfo a verifier reads, and the envelope's certificates. */
function signerOf(signed: Uint8Array) {
    const child = (node: DerNode, index: number) => {
        const found = derChildren(signed, node)[index];
        if (!found) throw new Error(`No child ${index}`);
        return found;
    };
    const signedData = child(child(derNode(signed), 1), 0);
    const parts = derChildren(signed, signedData);
    const certificates = parts.find(node => node.tag === 0xa0);
    const signerInfos = parts.at(-1);
    if (!certificates || !signerInfos) throw new Error("No certificates or signer infos");
    const signerInfo = child(signerInfos, 0);
    const [, sid, , attributes, , signature] = derChildren(signed, signerInfo);
    if (!sid || !attributes || !signature) throw new Error("Incomplete signer info");
    const attributesTlv = derTlv(signed, attributes);
    const attributeValues = new Map(
        derChildren(signed, attributes).map(attribute => {
            const [type, values] = derChildren(signed, attribute);
            if (!type || !values) throw new Error("Incomplete attribute");
            return [hex(derTlv(signed, type)), hex(derTlv(signed, child(values, 0)))];
        }),
    );
    return {
        certificates: derChildren(signed, certificates).map(node => derTlv(signed, node)),
        issuer: new TextDecoder().decode(derTlv(signed, child(sid, 0))),
        serial: hex(derContent(signed, child(sid, 1))),
        /** Signed attributes are signed as a SET, not as their [0] IMPLICIT encoding. */
        signedAttributes: Uint8Array.of(0x31, ...attributesTlv.subarray(1)),
        attributeValues,
        signature: derContent(signed, signature),
    };
}

describe("signProfile", () => {
    it("wraps the profile in CMS signed data that an RSA certificate verifies", async () => {
        const signed = await signProfile(
            content,
            {
                certificateChain: profileSigningRsaCertificate + profileSigningCa,
                privateKey: profileSigningRsaKey,
            },
            signedAt,
        );

        expect(signedContent(signed)).toEqual(content);
        const signer = signerOf(signed);
        const publicKey = new X509Certificate(profileSigningRsaCertificate).publicKey;
        expect(verify("sha256", signer.signedAttributes, publicKey, signer.signature)).toBe(true);
        expect(signer.certificates).toEqual([
            pemDer(profileSigningRsaCertificate),
            pemDer(profileSigningCa),
        ]);
        expect(signer.issuer).toContain("pkg test profile-signing CA");
        expect(signer.serial).toBe("0123456789abcdef");
    });

    it("signs with an ECDSA P-256 key, naming the signer by issuer and serial number", async () => {
        const signed = await signProfile(
            content,
            {
                certificateChain: profileSigningEcCertificate + profileSigningCa,
                privateKey: profileSigningEcKey,
            },
            signedAt,
        );

        const signer = signerOf(signed);
        const publicKey = new X509Certificate(profileSigningEcCertificate).publicKey;
        expect(verify("sha256", signer.signedAttributes, publicKey, signer.signature)).toBe(true);
        expect(signer.issuer).not.toContain("server.example.com");
        expect(signer.serial).toBe("00f1e2d3c4b5a69788");
    });

    it("signs the content type, the content's digest and the signing time", async () => {
        const signed = await signProfile(
            content,
            { certificateChain: profileSigningEcCertificate, privateKey: profileSigningEcKey },
            signedAt,
        );

        const { attributeValues } = signerOf(signed);
        const digest = createHash("sha256").update(content).digest("hex");
        expect(attributeValues.get(oids.contentType)).toBe(oids.data);
        expect(attributeValues.get(oids.messageDigest)).toBe(`0420${digest}`);
        const utcTime = Buffer.from("261208120000Z").toString("hex");
        expect(attributeValues.get(oids.signingTime)).toBe(`170d${utcTime}`);
    });

    it("refuses a key that is neither RSA nor ECDSA P-256", async () => {
        const ed25519 =
            "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIBu0Ga3t1OqtlHTJhTbqDj0rQqXpVxmKMJMV/+vnm0WY\n-----END PRIVATE KEY-----\n";
        await expect(
            signProfile(
                content,
                { certificateChain: profileSigningEcCertificate, privateKey: ed25519 },
                signedAt,
            ),
        ).rejects.toThrow(/RSA or ECDSA P-256/);
    });
});
