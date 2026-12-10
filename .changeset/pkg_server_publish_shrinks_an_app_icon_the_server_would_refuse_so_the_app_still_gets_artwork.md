---
default: patch
---

# pkg server publish shrinks an app icon the server would refuse, so the app still gets artwork

An app whose icon was larger than the server accepts as artwork got the placeholder icon, and `pkg server publish` warned that the icon was not used. pkg now writes a smaller PNG of the icon, with per-row filters that compress better and without an alpha channel when the icon is opaque. When it is still too large, pkg halves the icon's width and height until it fits, down to 128 pixels on a side. When no size fits, pkg publishes the build without artwork and warns, as before. The receipt gives the artwork's size in pixels and bytes, as `artwork` with `--output json`, and `pkg server publish --ipa <path> --dry-run` reports the artwork it would send.
