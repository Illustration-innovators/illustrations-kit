/* An in-memory stand-in for `aws s3api` against the staging definitions
   bucket, with that bucket's rules and the publishing role's limits:

   - put-object must carry --if-none-match "*" (the bucket policy refuses any
     other write under definitions/), and an existing key answers
     PreconditionFailed;
   - put-object must carry --checksum-sha256, and S3 refuses a body that
     does not match it (BadDigest);
   - the role may write and read only under definitions/<allowed client>--*;
   - the role cannot list: list calls are refused, and reading a missing
     object answers 403, not 404;
   - multipart uploads are refused.

   Errors are thrown the way execFileSync throws for the aws command line:
   an Error with the CLI's error text in `stderr`. */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { AwsCli } from "../src/publish.ts";

export interface StoredObject {
  body: Buffer;
  contentType: string;
  cacheControl: string;
  checksum: string;
}

const fail = (code: string, operation: string, message: string) =>
  Object.assign(new Error(`aws exited with an error`), { stderr: `\nAn error occurred (${code}) when calling the ${operation} operation: ${message}\n` });

export function fakeS3(options: { bucket?: string; clientKeys?: string[] } = {}) {
  const bucket = options.bucket ?? "test-definitions-bucket";
  const clientKeys = options.clientKeys ?? ["sample-carrier"];
  const objects = new Map<string, StoredObject>();
  const calls: string[] = [];
  /** Throws a plain failure on the put with this 1-based number (a network
   *  error, say) without storing anything. */
  let failOnPut: number | undefined;
  let puts = 0;

  const arg = (args: string[], name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const mayUse = (key: string) => clientKeys.some((c) => key.startsWith(`definitions/${c}--`));
  const sha = (body: Buffer) => createHash("sha256").update(body).digest("base64");

  const aws: AwsCli = (args) => {
    const [service, op] = args;
    const key = arg(args, "--key") ?? "";
    calls.push(`${op} ${key}`.trim());
    if (service !== "s3api") throw fail("InvalidCommand", String(op), "only s3api is used");
    if (arg(args, "--bucket") !== bucket) throw fail("NoSuchBucket", "Unknown", "wrong bucket");
    switch (op) {
      case "put-object": {
        puts += 1;
        if (failOnPut === puts) throw Object.assign(new Error("Connection was closed before we received a valid response"), { stderr: "\nConnection was closed before we received a valid response from endpoint URL\n" });
        if (!mayUse(key)) throw fail("AccessDenied", "PutObject", "Access Denied");
        if (arg(args, "--if-none-match") !== "*") throw fail("AccessDenied", "PutObject", "Access Denied");
        if (objects.has(key)) throw fail("PreconditionFailed", "PutObject", "At least one of the pre-conditions you specified did not hold");
        const body = readFileSync(arg(args, "--body") ?? "");
        const checksum = arg(args, "--checksum-sha256");
        if (!checksum) throw fail("InvalidRequest", "PutObject", "the test bucket requires a SHA-256 checksum");
        if (checksum !== sha(body)) throw fail("BadDigest", "PutObject", "The SHA256 you specified did not match the calculated checksum.");
        objects.set(key, { body, contentType: arg(args, "--content-type") ?? "binary/octet-stream", cacheControl: arg(args, "--cache-control") ?? "", checksum });
        return JSON.stringify({ ETag: '"x"', ChecksumSHA256: checksum, ChecksumType: "FULL_OBJECT" });
      }
      case "head-object": {
        const object = objects.get(key);
        if (!object || !mayUse(key)) throw fail("403", "HeadObject", "Forbidden");
        const head: Record<string, unknown> = { ContentLength: object.body.length, ContentType: object.contentType, CacheControl: object.cacheControl };
        if (arg(args, "--checksum-mode") === "ENABLED") head.ChecksumSHA256 = object.checksum;
        return JSON.stringify(head);
      }
      case "get-object": {
        const object = objects.get(key);
        if (!object || !mayUse(key)) throw fail("AccessDenied", "GetObject", "Access Denied");
        const range = /^bytes=(\d+)-(\d+)$/.exec(arg(args, "--range") ?? "");
        const body = range ? object.body.subarray(Number(range[1]), Number(range[2]) + 1) : object.body;
        writeFileSync(args[args.length - 1]!, body);
        return JSON.stringify({ ContentLength: body.length, ContentType: object.contentType });
      }
      case "list-objects":
      case "list-objects-v2":
        throw fail("AccessDenied", "ListObjectsV2", "Access Denied");
      case "create-multipart-upload":
        throw fail("AccessDenied", "CreateMultipartUpload", "Access Denied");
      default:
        throw fail("AccessDenied", String(op), "Access Denied");
    }
  };

  return {
    bucket,
    aws,
    objects,
    calls,
    failOnPut(n: number | undefined) {
      failOnPut = n;
      puts = 0;
    },
    /** Stores an object directly, as if something else had written it. */
    seed(key: string, body: Buffer, contentType: string) {
      objects.set(key, { body, contentType, cacheControl: "", checksum: sha(body) });
    },
  };
}
