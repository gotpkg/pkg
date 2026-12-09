import { signedDataEnvelope } from "./cms";
import { xmlPlist } from "./plist";

export interface DeviceResponseOptions {
    readonly udid: string;
    readonly challenge: string;
    /** Default iPhone17,1. */
    readonly product?: string;
    /** Default 24A335. */
    readonly version?: string;
    /** Default Sam's iPhone. */
    readonly deviceName?: string;
}

/**
 * What iOS Settings posts after a member installs an enrollment profile: the device's attributes
 * and the challenge, in a CMS signed-data envelope (without the device's real signature).
 */
export function buildDeviceResponse(options: DeviceResponseOptions): Uint8Array {
    return signedDataEnvelope(
        xmlPlist({
            UDID: options.udid,
            CHALLENGE: options.challenge,
            PRODUCT: options.product ?? "iPhone17,1",
            VERSION: options.version ?? "24A335",
            DEVICE_NAME: options.deviceName ?? "Sam's iPhone",
        }),
    );
}
