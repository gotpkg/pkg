function escapeXml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}

/** The itms-services manifest iOS reads to install one IPA. Every value is XML-escaped. */
export function installationManifest(item: {
    readonly ipaUrl: string;
    readonly bundleId: string;
    readonly version: string;
    readonly title: string;
}): string {
    const string = (value: string) => `<string>${escapeXml(value)}</string>`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>${string("software-package")}
          <key>url</key>${string(item.ipaUrl)}
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>${string(item.bundleId)}
        <key>bundle-version</key>${string(item.version)}
        <key>kind</key>${string("software")}
        <key>title</key>${string(item.title)}
      </dict>
    </dict>
  </array>
</dict>
</plist>
`;
}
