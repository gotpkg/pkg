---
default: minor
---

# Enroll members' iPhones and re-sign builds for them automatically

Members of a pkg server can now enroll their iPhone from the server's website: Safari downloads a short-lived profile, and installing it in Settings sends the iPhone's identifier to the server and leaves nothing installed. Nobody has to look up or send a UDID anymore. The website then tells the member how far their device is, and in its settings they can enroll a replacement iPhone or an iPad, rename devices and remove old ones.

With an App Store Connect API key in the server's settings, the server registers enrolled devices with Apple itself, waits out Apple's processing delay, and tells administrators by email and signed webhook when current builds miss a device. `pkg server resign` on your Mac then re-signs those builds, app extensions included, with fresh provisioning profiles and replaces them on the server in place: the version and build number stay the same and members get no new-build notification. Run it once, keep it polling with `--poll 15m`, or let it react to webhooks with `--listen`. Signing still happens only on your Mac. `pkg server devices` lists every enrolled device, its registration with Apple and the builds that miss it.

Administrators manage webhook endpoints, enrolled devices and failed registrations under Provisioning and Webhooks in the website's settings. Without an App Store Connect key, the server still collects UDIDs for you to register by hand.
