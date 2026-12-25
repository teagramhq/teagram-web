# Private builds

The [README](../README.md#build) has the commands.

## Target

The endpoint must be a normalized `wss://` URL outside `telegram.org` and its subdomains, and must target the Teagram server. The key file must contain exactly one 2048-bit RSA public key with exponent 65537 in either `RSA PUBLIC KEY` (PKCS#1) or `PUBLIC KEY` (SPKI) PEM format. It must not contain private key material.

## Production builds

Build the reviewed private deployment artifact with `pnpm run build:deployment-artifact`. Production Vite builds without a valid private target fail closed; the verified `dist-private/` output is the only bundle accepted by the Telegram Web serving image.

## Checks and contents

The build fails closed when target validation or the production-bundle audit fails. The audit rejects Telegram MTProto hostnames and IPs, HTTP MTProto transports, Telegram or test RSA keys, and additional WSS targets. A successful private artifact contains a restrictive CSP and the `mtproto-target.json` sidecar with only `mode`, normalized `endpoint`, RSA `fingerprint`, `sourceCommit`, and the completed artifact `artifactDigest`. The digest excludes the sidecar itself. Verify an existing output with `MTPROTO_TARGET_MODE=private pnpm run check-bundle -- dist-private`; private mode fails if the sidecar is missing.

Do not edit the sidecar or swap endpoints and keys in an existing output. Build a new artifact with the desired three variables. Production builds fail closed when the private target is missing or invalid. For the deployment artifact, use `pnpm run build:deployment-artifact`; it loads the checked-in reviewed target, verifies its key hash, builds into `dist-private`, and verifies the result.

The `Private MTProto Artifact Request` workflow is the data-only manual entry point. It accepts a target ref as input and records it without checking out code or installing dependencies. The trusted `Private MTProto Artifact Publication` workflow receives only successful requests from the reviewed `master` workflow, resolves `refs/heads/master` or an exact release tag listed with its reviewed commit in `ci/private-artifact-reviewed-release-refs.json`, and rejects every other ref before dependency installation. It snapshots the reviewed target attestation and public key before the build, checks out only the allowlisted commit, and re-verifies the downloaded bundle, sidecar digest, source commit, CSP, and snapshot in an isolated publisher before upload. Changing the workflow definition, target, public-key bytes, or source commit without passing the reviewed request and snapshot checks fails closed.

## Creating an account

On a private Teagram Web build, start at the sign-in page and choose **Create account**. Enter a username, display name, password, and password confirmation. On an invite-only server, enter the invite secret as well. Choose **Create account** to submit; the account is signed in when setup completes, and the username and password are used for future sign-ins.
