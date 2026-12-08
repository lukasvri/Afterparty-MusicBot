# GitHub validation and tested builds

The canonical `.github/workflows/core.yml` validates pull requests and every
`main` push. It does not deploy Core or the website. Production updates remain a
separate owner-approved local operation.

## Checks and artifacts

- `deployer` runs the Python failure, recovery and release-verification tests.
- `core` builds the final Linux amd64 image through the Dockerfile's validation
  stage, reuses GitHub Actions build-cache layers, then probes that exact loaded
  image. `website checks` runs lint, typechecks, application tests and the production
  build. Browser journeys run in three parallel `browser n/3` jobs. The file groups in
  `apps/web/scripts/browser-ci.ts` are balanced by measured time, and unlisted files
  run in the last group. Shard 1 also measures startup; shard 2 runs the Core stack journey.
  The required `website` job only passes when `website checks` and every shard pass,
  so branch rules and the host's release check keep using the same job name.
- PRs and `main` pushes run validation without packaging release archives. A
  known independent playback, presentation or documentation diff may omit only
  the extended eight-round quiz. Game, shared, dependency, workflow, unknown and
  incomplete diffs retain the full browser suite. Manual validation and signed
  builds always run the full suite.
- To publish signed, commit-addressed build assets, dispatch **Core validation**
  on canonical `main` with **publish_build** selected and **coverage_only** clear.
  The validation jobs package their exact outputs and the release job signs and
  publishes them only after all three jobs pass. Manual jobs retain the
  `manual / ` prefix, separate from required PR checks.

The job names and workflow path are part of the host's provenance policy. Keep
these identities stable or update and test that policy in the same reviewed
change. Archive names, signed subjects and manifest fields are also contracts.

Actions use full commit SHAs and Node.js 24 runtimes. Jobs use `ubuntu-24.04` so a
change to `ubuntu-latest` does not silently change the build environment. Ordinary
jobs get read-only repository access; only `release` receives the write and OIDC
permissions needed for publication and attestation. Checkout does not retain
credentials. New PR commits and main pushes cancel superseded validation for
that PR or main respectively. Manual builds are independent of those runs.

Temporary workflow artifacts expire after three days. They contain compressed
payloads, so artifact transport uses compression level zero. Published releases
retain the signed assets independently of temporary workflow artifact retention.
Build caches speed up validation; they do not replace the tests or signed source
and asset checks enforced by the server.

## Security analysis

The separate `dependency-review` job compares dependency snapshots on every PR
to `main`. It blocks newly introduced or changed dependencies with known high or
critical vulnerabilities, including runtime, development and unknown scopes.
Existing untouched dependencies are not a new finding in this comparison. It
does not introduce a license allowlist, post PR comments, check out PR code or
install packages. Its workflow token is read-only and the action is pinned to a
Node.js 24 release. Run it on all main PRs, including documentation-only changes,
so a required check is never missing because of a path filter.

CodeQL uses GitHub's default setup with the default high-precision query suite
for GitHub Actions, JavaScript/TypeScript and Python. Standard GitHub-hosted
runners scan pushes and PRs to `main` and protected branches, plus a weekly scan.
This configuration is managed in repository security settings rather than a
second CodeQL workflow in this repository. An enabled configuration is not proof
of a clean scan; inspect the completed analyses and triage their findings.

These checks use GitHub compute, not the host running Core. Neither check
deploys or restarts production. After the new dependency-review job passes,
add its GitHub Actions identity to the default branch's required status checks.

## Repository settings

Protect the default branch with a pull request, resolved review conversations,
up-to-date source and the GitHub Actions checks `deployer`, `core` and `website`.
Block deletion and force pushes, without a bypass list. A solo-maintainer
repository can require zero external approvals while keeping those checks
mandatory. Keep experimental `beta` and `dev` branches outside this ruleset.

Use read-only default workflow-token permissions and keep PR creation/approval
by Actions disabled. The release job explicitly declares its narrower exception.
Enable dependency alerts and security-update proposals, and retain secret
scanning and push protection when available for the public repository.

The Dependabot configuration proposes one grouped Actions update at a time each
week. npm version-update proposals are disabled; grouped npm security fixes may
still be proposed for both locked dependency trees. These are review proposals,
not automatic merges, bot updates or production deployments. Reconcile product
versions and release notes before accepting a dependency PR.

See [release policy](RELEASING.md) and [remote update checks](REMOTE_DEPLOY.md).
