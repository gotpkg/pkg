import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { AwsClient } from "aws4fetch";
import type { TestProject } from "vitest/node";

// RustFS 1.0.7, an S3-compatible server that enforces S3's rules (Content-Length on PUT, the 5 MiB
// part floor, NoSuchUpload), pinned by digest. MinIO no longer publishes images.
const IMAGE =
    "rustfs/rustfs@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c";
const READY_TIMEOUT_MS = 60_000;

export interface S3TestSettings {
    endpoint: string;
    bucket: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
}

declare module "vitest" {
    interface ProvidedContext {
        s3: S3TestSettings;
    }
}

const docker = (...args: string[]) => promisify(execFile)("docker", args);

/** Vitest global setup: one disposable S3-compatible server in Docker for the s3 project. */
export default async function startS3Server(project: TestProject) {
    const container = `server-s3-test-${randomUUID()}`;
    const settings = {
        bucket: "server-test",
        region: "us-east-1",
        accessKeyId: "server-test-access",
        secretAccessKey: randomUUID(),
    };
    await docker(
        "run",
        "--detach",
        "--rm",
        "--name",
        container,
        "--publish",
        "127.0.0.1::9000",
        "--env",
        `RUSTFS_ACCESS_KEY=${settings.accessKeyId}`,
        "--env",
        `RUSTFS_SECRET_KEY=${settings.secretAccessKey}`,
        IMAGE,
        "/data",
    );
    const stop = () => docker("rm", "--force", container).then(() => undefined);
    try {
        const { stdout } = await docker("port", container, "9000/tcp");
        const endpoint = `http://${stdout.trim().split("\n")[0]}`;
        await createBucketOnceReady({ ...settings, endpoint });
        project.provide("s3", { ...settings, endpoint });
    } catch (error) {
        await stop();
        throw error;
    }
    return stop;
}

/** Creates the bucket, retrying while the server is still starting (it answers 503 then). */
async function createBucketOnceReady(settings: S3TestSettings): Promise<void> {
    const aws = new AwsClient({ ...settings, service: "s3", retries: 0 });
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let status = 0;
    while (Date.now() < deadline) {
        status = await aws.fetch(`${settings.endpoint}/${settings.bucket}`, { method: "PUT" }).then(
            response => response.status,
            () => 0,
        );
        if (status === 200) return;
        // Polls an external process's readiness; there is no event to await.
        await delay(250);
    }
    throw new Error(`The S3 test server did not create the test bucket (last status ${status}).`);
}
