# The conformance suite's workerd config, and the reference wiring for the shim:
#
#   R2 binding --> workerd's bundled /workerd/r2.js --BLOBS--> s3blobs (this shim) --> S3 server
#
# A self-host config wires Capgo's R2 bindings (ATTACHMENT_BUCKET, PLUGIN_STATE_POINTERS, ...)
# exactly like `R2` below: `r2Bucket` to the `r2` service, with the S3 bucket name in its props.
# Run with: workerd serve --experimental workerd.capnp (r2.js and `bucket`-style services are
# experimental). Build ../../dist/s3blobs.js first (`bun run r2-shim:build` at the repo root).

using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "probe", worker = (
      modules = [(name = "probe.js", esModule = embed "probe.js")],
      compatibilityDate = "2026-11-01",
      bindings = [
        (name = "R2", r2Bucket = (name = "r2", props = (json = "{\"bucket\": \"capgo-r2\"}"))),
        (name = "R2_NOT_ALLOWED", r2Bucket = (name = "r2", props = (json = "{\"bucket\": \"not-allowed\"}"))),
      ],
    )),
    (name = "r2", worker = (
      modules = [(name = "r2.js", bundled = "/workerd/r2.js")],
      compatibilityDate = "2026-11-01",
      bindings = [(name = "BLOBS", service = "s3blobs")],
    )),
    (name = "s3blobs", worker = (
      modules = [(name = "s3blobs.js", esModule = embed "../../dist/s3blobs.js")],
      compatibilityDate = "2026-11-01",
      bindings = [
        (name = "S3_ENDPOINT", fromEnvironment = "S3_ENDPOINT"),
        (name = "S3_REGION", fromEnvironment = "S3_REGION"),
        (name = "S3_ACCESS_KEY_ID", fromEnvironment = "S3_ACCESS_KEY_ID"),
        (name = "S3_SECRET_ACCESS_KEY", fromEnvironment = "S3_SECRET_ACCESS_KEY"),
        (name = "S3_BUCKETS", fromEnvironment = "S3_BUCKETS"),
      ],
      # Only the S3 server is reachable from the shim; in compose it is on the private network.
      globalOutbound = "s3-network",
    )),
    (name = "s3-network", network = (allow = ["private", "local"])),
  ],
  sockets = [
    (name = "probe", address = "127.0.0.1:8795", http = (), service = "probe"),
    # The shim on its own, for tests that call it directly (never exposed in a real stack).
    (name = "shim", address = "127.0.0.1:8796", http = (), service = "s3blobs"),
  ],
);
