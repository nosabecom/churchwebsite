# Security maintenance

Use Node.js 26.15.1 or a newer patched 26.x release and the pinned pnpm version.
Run `pnpm audit` for the complete dependency report. CI checks all severities,
with the following explicit exceptions because no patched npm release exists
as of 2026-12-23. Exceptions are not declarations that the packages are safe.

- **GHSA-vfj7-8cjw-p6xm / braces <=3.0.3:** recursive brace patterns can exhaust
  the stack. This is a build-tool dependency. Do not process untrusted glob
  patterns. Remove the CI exception once an upstream fixed release is available.
  https://github.com/micromatch/braces/issues/70

Security overrides in `pnpm-workspace.yaml` force patched transitive versions
where an upstream package pins a vulnerable release:

- `js-yaml` 3.15.2 and `smol-toml` ^1.9.1 for `@vercel/frameworks` (Sanity CLI).
- `minimatch` ^11.0.21 for `@oclif/core` 4.x (Sanity CLI).
- `css-select` ^7, `css-what` ^8.1 and `domutils` ^4.1 for `svgo` 4.1 (Astro).

Remove each override once the upstream package ships a patched dependency
range, then confirm `pnpm audit` stays clean.
