import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
    access,
    type FileHandle,
    mkdir,
    open,
    readdir,
    readFile,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ArtifactStorage, CompletedPart } from "@gotpkg/server-core";

import { fileRangeStream, writeStream } from "./file-stream";

// No segment starts with a dot, so neither `.` nor `..` can climb out of the objects directory.
const KEY_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const GENERATED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Artifact storage in a directory on a persistent volume. Objects appear only by atomic rename of
 * a complete, synced file, so a crash never leaves a partial object under its key. Multipart
 * writes stage each part as its own file and assemble them by streaming, one chunk at a time.
 *
 * Layout: `objects/<key>`, `multipart/<id>/key` plus one `<part number>.<tag>` file per part, and
 * `tmp/` for files being written.
 */
export function filesystemStorage(root: string): ArtifactStorage {
    const directories = {
        objects: join(root, "objects"),
        multipart: join(root, "multipart"),
        staging: join(root, "tmp"),
    };

    const writeAtomically = (
        target: string,
        fill: (file: FileHandle) => Promise<void>,
        parent: TargetParent = "create",
    ) => writeFileAtomically(directories.staging, target, fill, parent);

    // Errors carry S3's codes (NoSuchUpload, InvalidPart), as the other backends report them.
    async function multipartDirectory(key: string, multipartId: string): Promise<string> {
        const missing = new Error("NoSuchUpload: no such multipart upload for this key.");
        if (!GENERATED_ID.test(multipartId)) throw missing;
        const directory = join(directories.multipart, multipartId);
        const owner = await readFile(join(directory, "key"), "utf8").catch(missingAs(null));
        if (owner !== key) throw missing;
        return directory;
    }

    return {
        async createMultipart(key) {
            objectPath(directories.objects, key);
            const multipartId = randomUUID();
            const directory = join(directories.multipart, multipartId);
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, "key"), key, { flag: "wx" });
            return multipartId;
        },

        async uploadPart(key, multipartId, partNumber, body, length) {
            const directory = await multipartDirectory(key, multipartId);
            const tag = randomUUID();
            // The part lands only in a multipart directory that still exists: an abort while it
            // streamed must not be undone by recreating the directory around it.
            await writeAtomically(
                partPath(directory, { partNumber, tag }),
                async file => {
                    if ((await writeStream(file, body, length)) !== length) {
                        throw new Error("The part is shorter than its declared length.");
                    }
                },
                "existing",
            ).catch(abortedAsNoSuchUpload);
            await removeReplacedParts(directory, partNumber, tag).catch(abortedAsNoSuchUpload);
            return tag;
        },

        async completeMultipart(key, multipartId, parts) {
            const directory = await multipartDirectory(key, multipartId);
            const sources = [...parts]
                .sort((a, b) => a.partNumber - b.partNumber)
                .map(part => partPath(directory, part));
            await Promise.all(sources.map(requirePart));
            await writeAtomically(objectPath(directories.objects, key), async file => {
                for (const source of sources) {
                    for await (const chunk of createReadStream(source)) await file.write(chunk);
                }
            });
            await rm(directory, { recursive: true, force: true });
        },

        async abortMultipart(key, multipartId) {
            const directory = await multipartDirectory(key, multipartId).catch(() => null);
            if (directory !== null) await rm(directory, { recursive: true, force: true });
        },

        async put(key, bytes) {
            await writeAtomically(objectPath(directories.objects, key), async file => {
                await file.write(bytes);
            });
        },

        async head(key) {
            const file = await open(objectPath(directories.objects, key), "r").catch(
                missingAs(null),
            );
            if (file === null) return null;
            try {
                return { size: (await file.stat()).size };
            } finally {
                await file.close();
            }
        },

        async get(key, range) {
            const file = await open(objectPath(directories.objects, key), "r").catch(
                missingAs(null),
            );
            if (file === null) return null;
            if (range !== undefined) return fileRangeStream(file, range.offset, range.length);
            const { size } = await file.stat().catch(async error => {
                await file.close();
                throw error;
            });
            return fileRangeStream(file, 0, size);
        },

        async delete(key) {
            await rm(objectPath(directories.objects, key), { force: true });
        },
    };
}

function objectPath(objectsDirectory: string, key: string): string {
    const segments = key.split("/");
    if (!segments.every(segment => KEY_SEGMENT.test(segment))) {
        throw new Error(`The storage key ${JSON.stringify(key)} is not a relative path.`);
    }
    return join(objectsDirectory, ...segments);
}

function partPath(directory: string, part: CompletedPart): string {
    if (
        !Number.isSafeInteger(part.partNumber) ||
        part.partNumber < 1 ||
        !GENERATED_ID.test(part.tag)
    ) {
        throw new Error("InvalidPart: no such part.");
    }
    return join(directory, `${part.partNumber}.${part.tag}`);
}

/** Fails unless the part file exists: a later upload of its number replaces it under a new tag. */
async function requirePart(path: string): Promise<void> {
    await access(path).catch(() => {
        throw new Error("InvalidPart: the part was replaced or never uploaded.");
    });
}

async function removeReplacedParts(directory: string, partNumber: number, kept: string) {
    const replaced = (await readdir(directory)).filter(
        name => name.startsWith(`${partNumber}.`) && name !== `${partNumber}.${kept}`,
    );
    await Promise.all(replaced.map(name => rm(join(directory, name), { force: true })));
}

/** Whether a write creates the target's directory, or requires it to exist already. */
type TargetParent = "create" | "existing";

/** Writes and syncs a new file in `staging`, then renames it over `target`. */
async function writeFileAtomically(
    staging: string,
    target: string,
    fill: (file: FileHandle) => Promise<void>,
    parent: TargetParent,
): Promise<void> {
    await mkdir(staging, { recursive: true });
    const temporary = join(staging, randomUUID());
    const file = await open(temporary, "wx");
    try {
        try {
            await fill(file);
            await file.sync();
        } finally {
            await file.close();
        }
        if (parent === "create") await mkdir(dirname(target), { recursive: true });
        await rename(temporary, target);
    } catch (error) {
        await rm(temporary, { force: true });
        throw error;
    }
    await syncDirectory(dirname(target));
}

/** Makes a rename into `directory` durable. */
async function syncDirectory(directory: string): Promise<void> {
    const handle = await open(directory, "r");
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
}

/** A part whose multipart directory vanished was aborted meanwhile, as S3 and R2 report it. */
function abortedAsNoSuchUpload(error: unknown): never {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") {
        throw new Error("NoSuchUpload: the multipart upload was aborted.", { cause: error });
    }
    throw error;
}

function missingAs<T>(fallback: T) {
    return (error: unknown): T => {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code === "ENOENT" || code === "ENOTDIR") return fallback;
        throw error;
    };
}
