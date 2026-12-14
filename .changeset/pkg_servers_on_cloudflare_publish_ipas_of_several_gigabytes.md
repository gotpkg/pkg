---
default: patch
---

# pkg servers on Cloudflare publish IPAs of several gigabytes

Publishing an IPA of a few gigabytes to a pkg server on Cloudflare Workers stopped at "Publishing" with "A Worker script configured by the website owner exceeded its resource limits (CPU time or memory) and was terminated." Before it publishes, the server reads the whole IPA back to check its SHA-256, which takes about 16 seconds of CPU time per GiB there, so an IPA of about 2 GiB or more needed longer than the 30 seconds Cloudflare allows a request by default. The server's Worker now deploys with Cloudflare's maximum of 5 minutes, enough for the largest IPA a pkg server accepts (4 GiB). Deploy the server again to get it. An IPA that failed this way publishes when you run the same `pkg server publish` command again within a day, without uploading it again. Servers running the Docker image were not affected.
