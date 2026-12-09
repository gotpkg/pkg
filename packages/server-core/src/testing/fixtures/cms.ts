import { concat } from "./plist";

const signedDataOid = Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02);
const dataOid = Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01);

function der(tag: number, ...contents: Uint8Array[]): Uint8Array {
    const body = concat(contents);
    const length = body.length;
    const lengthBytes =
        length < 0x80
            ? Uint8Array.of(length)
            : length < 0x100
              ? Uint8Array.of(0x81, length)
              : length < 0x10000
                ? Uint8Array.of(0x82, length >> 8, length & 0xff)
                : Uint8Array.of(0x83, length >> 16, (length >> 8) & 0xff, length & 0xff);
    return concat([Uint8Array.of(tag), lengthBytes, body]);
}

/**
 * A CMS SignedData envelope around `content`, shaped like embedded.mobileprovision. It carries
 * no certificates or signatures: the server reads the profile, it does not verify Apple's
 * signature.
 */
export function signedDataEnvelope(content: Uint8Array): Uint8Array {
    return der(
        0x30,
        der(0x06, signedDataOid),
        der(
            0xa0,
            der(
                0x30,
                der(0x02, Uint8Array.of(1)),
                der(0x31),
                der(0x30, der(0x06, dataOid), der(0xa0, der(0x04, content))),
                der(0x31),
            ),
        ),
    );
}
