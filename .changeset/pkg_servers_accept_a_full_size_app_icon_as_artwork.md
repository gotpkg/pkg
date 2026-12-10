---
default: patch
---

# pkg servers accept a full-size app icon as artwork

The largest artwork a pkg server accepts grows from 1 MiB to 5 MiB, enough for any 1024-pixel app icon, so `pkg server publish` sends the icon at full size. The pkg app on iPhone and iPad loads artwork of that size too.
