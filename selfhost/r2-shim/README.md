# R2 shim: S3-backed `BLOBS` for self-hosted workerd

Self-host only. This Worker is never deployed to Cloudflare and never bundled into Capgo's Workers.

On a self-hosted workerd, Capgo's R2 bindings (`ATTACHMENT_BUCKET`, `PLUGIN_STATE_POINTERS`, `SNIPPET_EDGE_STATS_LOGS`) keep using workerd's bundled R2 Worker, `/workerd/r2.js`, which implements the R2 API. r2.js stores objects through a `BLOBS` service. This shim is that service, over S3:

```
R2 binding --> /workerd/r2.js --BLOBS--> s3blobs (this shim) --> S3 server
```

The R2 object `<key>` in bucket `<bucket>` is the S3 object `<key>` in S3 bucket `<bucket>`, so **R2 key = S3 key**. The R2 bindings and Capgo's `utils/s3.ts` (presigned URLs, sizes, deletes) see the same objects. No Capgo code changes.

r2.js keeps all the R2 semantics (conditionals, checksums, ranges, list cursors, multipart rules). The shim serves the small HTTP API documented on `ClusterBucket` in workerd's `workerd.capnp`, which is the API r2.js calls.

## Wiring

`test/conformance/workerd.capnp` is the reference config. For each R2 binding:

```capnp
(name = "ATTACHMENT_BUCKET", r2Bucket = (name = "r2", props = (json = "{\"bucket\": \"capgo\"}"))),
```

The `r2` service is `bundled = "/workerd/r2.js"` with `BLOBS` bound to the shim. The shim's `globalOutbound` is a `network` service that allows only the S3 server's network (`private`). Run workerd with `--experimental`: r2.js is experimental.

Build the module with `bun run r2-shim:build`, which writes `selfhost/r2-shim/dist/s3blobs.js`.

| Binding                                    |                                                                                              |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `S3_ENDPOINT`                              | The S3 server's origin, path-style, such as `http://s3:9000`. No path, query or credentials. |
| `S3_REGION`                                | Defaults to `us-east-1` (Garage uses `garage`).                                              |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Credentials.                                                                                 |
| `S3_BUCKETS`                               | The buckets R2 may reach, comma-separated. A binding's `bucket` prop must be one of them.    |

workerd is pinned to `1.20261129.1` (`WORKERD_VERSION` in the conformance test). The `BLOBS` API is experimental, so a workerd upgrade must pass the conformance suite first.

## Behaviour

- **Path safety.** The bucket must be in `S3_BUCKETS`. A key may not be empty or have a `.` or `..` segment. Each segment is percent-encoded. The built URL must keep the endpoint's origin and have exactly the path `/<bucket>/<encoded key>`; otherwise the request is refused before anything is sent.
- **Puts.** Up to 8 MiB is one S3 PUT, fenced by `If-Match` / `If-None-Match: *` as r2.js asks. More is streamed as a multipart upload in 8 MiB parts, so at most one part is held in memory. A body that fails (r2.js fails a put whose checksum doesn't match) aborts the upload, so nothing is stored. A precondition on a put over 8 MiB is refused: r2.js checks those itself before the put.
- **Parts.** Up to 64 MiB, held in memory so a retry can resend them. Capgo's parts are 5 MiB.
- **Retries.** 3 attempts with backoff on network errors, 429 and 5xx. A conditional PUT is not repeated after a network error, because it may have landed, and a repeat would answer a spurious `PreconditionFailed`. It is repeated only on 429 and 503.
- **Errors.** Answered as `{code, message}` with the S3 code. Server-specific codes are renamed to the ones r2.js knows, such as MinIO's `XMinioInvalidObjectName` to `InvalidObjectName`. An `<Error>` inside a 200 `CompleteMultipartUpload` answer is an error too.
- **XML.** A small, strict reader: all XML character references (MinIO writes ETags as `&#34;`), CDATA, no DOCTYPE.
- **Bytes as stored.** Objects with a `Content-Encoding` are passed through undecoded, as r2.js asks.

Limits that come from storing R2 in a plain object store (documented in r2.js): customMetadata must fit S3's 2 KB of user metadata; a listing that includes metadata is one HEAD per object; incomplete multipart uploads need a lifecycle rule on the bucket.

## S3 servers

The official `minio/minio` images no longer pull. The conformance suite ran against these candidates on 2026-12-02:

| Server                  | Image                                      | Conformance                    | Conditional PUT (`If-None-Match: *`, `If-Match`) |
| ----------------------- | ------------------------------------------ | ------------------------------ | ------------------------------------------------ |
| RustFS                  | `rustfs/rustfs:1.0.7`                      | 13/13                          | honoured                                         |
| SeaweedFS               | `chrislusf/seaweedfs:4.56`                 | 13/13                          | honoured                                         |
| MinIO (community build) | `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` | 13/13                          | honoured                                         |
| Garage                  | `dxflrs/garage:v2.6.0`                     | 12/12 run (fence test skipped) | **ignored**: every conditional PUT answers 200   |

Garage works for everything except fencing. Capgo's plugin-state pointers (`plugin_state_sync.ts`) use R2 compare-and-swap, which r2.js fences with conditional PUTs, so on Garage two concurrent writers can both win. Recommendation: **RustFS** (Apache-2.0, single binary, also what workerd's own Kubernetes sample uses) or SeaweedFS. The community MinIO build works but has no upstream behind it.

## Tests

```sh
bun run r2-shim:typecheck
bun run r2-shim:test            # unit tests; the conformance suite skips without its env

# Conformance against one S3 server (Docker), then stop it:
eval "$(selfhost/r2-shim/test/conformance/s3-server.sh start rustfs | sed 's/^/export /')"
R2_SHIM_CONFORMANCE=1 bun run r2-shim:test -- test/conformance
selfhost/r2-shim/test/conformance/s3-server.sh stop
```

The conformance suite starts the pinned workerd (`npx workerd@1.20261129.1`) with `test/conformance/workerd.capnp` and a probe Worker. It runs every R2 call Capgo uses (head, get with range and a `Range` header, put with httpMetadata, customMetadata, sha256 and onlyIf, delete, list with customMetadata, cursor and delimiter, multipart create, resume, uploadPart, complete and abort), and checks each from the S3 side with `@bradenmacdonald/s3-lite-client`, the client `utils/s3.ts` uses, and the other way round. CI runs it against RustFS, the default in selfhost/compose.yml, (`.github/workflows/selfhost_r2_shim.yml`).
