// The Node build serves its own static files: the hashed bundles under /assets/ and the files
// from public/. Only a plain relative path inside the client directory is ever opened.

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** The file under the client directory a request path names, or undefined for a page. */
export function staticAssetPath(pathname: string): string | undefined {
    const segments = pathname.slice(1).split("/");
    if (!pathname.startsWith("/") || !segments.every(segment => SEGMENT.test(segment))) {
        return undefined;
    }
    const isAsset = segments.length === 2 && segments[0] === "assets";
    const isPublicFile = segments.length === 1 && segments[0]!.includes(".");
    return isAsset || isPublicFile ? segments.join("/") : undefined;
}

const TYPES: Record<string, string> = {
    js: "text/javascript; charset=utf-8",
    mjs: "text/javascript; charset=utf-8",
    css: "text/css; charset=utf-8",
    svg: "image/svg+xml",
    png: "image/png",
    ico: "image/x-icon",
    webp: "image/webp",
    woff2: "font/woff2",
    txt: "text/plain; charset=utf-8",
    json: "application/json",
    webmanifest: "application/manifest+json",
};

export function contentType(path: string): string {
    const extension = path.slice(path.lastIndexOf(".") + 1);
    return TYPES[extension] ?? "application/octet-stream";
}
