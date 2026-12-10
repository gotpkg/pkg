/** The oldest major iOS version pkg runs on (README "Getting pkg"). */
export const PKG_MINIMUM_IOS = 27;

const IOS_DEVICE = /\((?:iPhone|iPad|iPod(?: touch)?);[^)]*like Mac OS X\)/;
const OS_TOKEN = /OS (\d+)_(\d+)/;
const SAFARI_VERSION = /Version\/(\d+)/;

/**
 * The major iOS version an iPhone's or iPad's browser reports, or undefined when it does not say
 * for certain. From iOS 26, Safari freezes the OS token at 18.6 or later and reports the real major
 * version as its own (`Version/26`); other browsers report the real OS token. A frozen-looking
 * token without Safari's version, as an in-app browser may send, is not certain.
 */
export function iosMajorVersion(userAgent: string): number | undefined {
    if (!IOS_DEVICE.test(userAgent)) {
        return undefined;
    }
    const safari = SAFARI_VERSION.exec(userAgent);
    const safariMajor = safari === null ? undefined : Number(safari[1]);
    if (safariMajor !== undefined && safariMajor >= 26) {
        return safariMajor;
    }
    const os = OS_TOKEN.exec(userAgent);
    if (os === null) {
        return undefined;
    }
    const [major, minor] = [Number(os[1]), Number(os[2])];
    if (major === 18 && minor >= 6 && safariMajor === undefined) {
        return undefined;
    }
    return major;
}

/** The kind of device a browser on iOS runs on, as enrollment names it ("Enroll this iPhone"). */
export type IosDeviceKind = "iPhone" | "iPad" | "iPod touch";

const DEVICE_KIND = /\((iPhone|iPad|iPod touch);[^)]*like Mac OS X\)/;

/**
 * The iPhone, iPad or iPod touch a browser reports running on, or undefined for any other
 * device, including an iPad whose Safari presents itself as a Mac.
 */
export function iosDeviceKind(userAgent: string): IosDeviceKind | undefined {
    return DEVICE_KIND.exec(userAgent)?.[1] as IosDeviceKind | undefined;
}

const MAC = /\(Macintosh;/;

/**
 * Whether the browser presents itself as a Mac, as Safari on an iPad does by default. Only the
 * browser can tell such an iPad from a Mac, by its touch screen.
 */
export function presentsAsMac(userAgent: string): boolean {
    return MAC.test(userAgent);
}
