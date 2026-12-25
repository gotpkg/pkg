import type { Compatibility } from "./compatibility";

export type SigningMode = "development" | "ad-hoc";
export type DeviceFamily = "iphone" | "ipad";

/** What the server learned from an IPA's own Info.plist, profile and code signature. */
export interface InspectedIpa {
    readonly teamId: string;
    readonly bundleId: string;
    readonly name: string;
    readonly version: string;
    readonly build: string;
    readonly minimumOS: string;
    readonly supportedDevices: DeviceFamily[];
    readonly signingMode: SigningMode;
    readonly profileExpiresAt: Date;
    readonly provisionedDevices: string[];
    readonly compatibility: Compatibility;
    /** The embedded app extensions, by bundle identifier. */
    readonly extensions: InspectedExtension[];
    /**
     * Serial numbers (uppercase hexadecimal) of the certificates the app's profile allows; null
     * when it lists none, or one the server cannot read.
     */
    readonly signingCertificates: string[] | null;
    /** The app's presence scheme, when its CFBundleURLTypes register exactly it; absent otherwise. */
    readonly presenceScheme?: string;
}

/** An embedded app extension, what its own provisioning profile says and how it is signed. */
export interface InspectedExtension {
    readonly bundleId: string;
    readonly provisionedDevices: string[];
    readonly profileExpiresAt: Date;
    /** The compatibility entitlements of the extension's own executable. */
    readonly compatibility: Compatibility;
}
