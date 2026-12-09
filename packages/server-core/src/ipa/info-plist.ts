import { ServerError } from "../errors";
import { isDict, type PlistValue, stringAt, stringsAt } from "../plist/plist";
import { parseVersion } from "../versions/version";
import type { DeviceFamily } from "./inspection";

export interface AppInfo {
    readonly bundleId: string;
    readonly name: string;
    readonly executable: string;
    readonly version: string;
    readonly build: string;
    readonly minimumOS: string;
    readonly supportedDevices: DeviceFamily[];
    readonly builtForSimulator: boolean;
}

const deviceFamilies: Record<number, DeviceFamily> = { 1: "iphone", 2: "ipad" };

function invalid(detail: string): ServerError {
    return new ServerError("ipa.metadata-invalid", `The app's Info.plist ${detail}.`);
}

/** The app's identity and release from its own Info.plist. */
export function readAppInfo(plist: PlistValue): AppInfo {
    if (!isDict(plist)) throw invalid("is not a dictionary");
    const required = (key: string) => {
        const value = stringAt(plist, key)?.trim();
        if (!value) throw invalid(`has no ${key}`);
        return value;
    };
    const bundleId = required("CFBundleIdentifier");
    if (!/^[A-Za-z0-9.-]+$/.test(bundleId)) throw invalid("has an invalid CFBundleIdentifier");
    const executable = required("CFBundleExecutable");
    if (executable.includes("/")) throw invalid("has an invalid CFBundleExecutable");
    const version = required("CFBundleShortVersionString");
    const build = required("CFBundleVersion");
    const minimumOS = required("MinimumOSVersion");
    for (const [key, value] of [
        ["CFBundleShortVersionString", version],
        ["CFBundleVersion", build],
        ["MinimumOSVersion", minimumOS],
    ]) {
        if (!parseVersion(value ?? ""))
            throw invalid(`has a ${key} that is not 1 to 3 numbers separated by dots`);
    }
    const families = plist.get("UIDeviceFamily");
    const supportedDevices = (Array.isArray(families) ? families : [1])
        .map(family => (typeof family === "number" ? deviceFamilies[family] : undefined))
        .filter((family): family is DeviceFamily => family !== undefined);
    return {
        bundleId,
        name:
            stringAt(plist, "CFBundleDisplayName")?.trim() ||
            stringAt(plist, "CFBundleName")?.trim() ||
            executable,
        executable,
        version,
        build,
        minimumOS,
        supportedDevices: [...new Set(supportedDevices)],
        builtForSimulator:
            (stringsAt(plist, "CFBundleSupportedPlatforms") ?? []).includes("iPhoneSimulator") ||
            stringAt(plist, "DTPlatformName") === "iphonesimulator",
    };
}
