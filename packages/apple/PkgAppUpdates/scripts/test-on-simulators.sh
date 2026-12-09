#!/usr/bin/env bash
# Runs the PkgAppUpdates tests on one simulator per iOS runtime build, for example:
#   scripts/test-on-simulators.sh 21A328 24B8117
# Several installed builds can share one runtime identifier, so each simulator is checked after it
# boots to prove the tests ran on exactly the requested build.
set -euo pipefail

if [ "$#" -eq 0 ]; then
    echo "usage: $0 <iOS simulator runtime build>..." >&2
    exit 64
fi

cd "$(dirname "$0")/.."
runtimes=$(xcrun simctl list runtimes --json)
devices=$(xcrun simctl list devices --json)
destinations=()

for build in "$@"; do
    runtime=$(jq -r --arg build "$build" \
        'first(.runtimes[] | select(.buildversion == $build and .isAvailable) | .identifier) // empty' <<<"$runtimes")
    if [ -z "$runtime" ]; then
        echo "error: the iOS simulator runtime $build is not installed." >&2
        echo "Install it with \`xcodebuild -downloadPlatform iOS -buildVersion $build\`, or, for runtimes Apple" >&2
        echo "distributes only to signed-in developers, from Xcode > Settings > Components." >&2
        exit 1
    fi

    name="PkgAppUpdates $build"
    udid=$(jq -r --arg name "$name" \
        'first(.devices[][] | select(.name == $name and .isAvailable) | .udid) // empty' <<<"$devices")
    if [ -z "$udid" ]; then
        device_type=$(jq -r --arg build "$build" \
            'first(.runtimes[] | select(.buildversion == $build) | .supportedDeviceTypes[] | select(.productFamily == "iPhone") | .identifier)' \
            <<<"$runtimes")
        udid=$(xcrun simctl create "$name" "$device_type" "$runtime")
    fi

    xcrun simctl bootstatus "$udid" -b >/dev/null
    actual=$(xcrun simctl getenv "$udid" SIMULATOR_RUNTIME_BUILD_VERSION)
    if [ "$actual" != "$build" ]; then
        echo "error: simulator $name runs iOS build $actual, not $build; another installed runtime shares its identifier." >&2
        exit 1
    fi
    destinations+=(-destination "id=$udid")
done

xcodebuild test -scheme PkgAppUpdates "${destinations[@]}" -derivedDataPath .build/xcode
