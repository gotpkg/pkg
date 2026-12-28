---
default: minor
---

# Show current-device app state in pkg

SDK apps can register a presence scheme so pkg shows when they are installed and offers Open. After such an app opens on the iPhone, pkg shows the build that last ran there. A launch never makes pkg offer Update or Reinstall, because another build may have replaced the one that ran. Those comparisons need the exact installed build and stay on the iPhone. The server and publisher inspect and configure presence schemes automatically.
