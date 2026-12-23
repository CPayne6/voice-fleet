# Reuse across the stack

For every subsystem, including authentication, networking, media, persistence, workers, tests and deployment, check existing workspace code first. Then look for a maintained SDK and a small official example before writing custom infrastructure. Start with the links in [the plan](docs/PLAN.md).

Prefer supported libraries over copied internals. Adapt only the pieces that fit the pinned versions and self-hosting model. Avoid extra services and hosted defaults. Check licenses, preserve notices and record the source URL and version or commit for imported code. Never copy demo credentials or permissive authorization defaults.

Test the integration at its boundaries, including denied access, disconnects and retries where applicable. Keep one React client for browser and Tauri.

## Web and Tauri design system

Before changing a web or Tauri interface, inspect [the shared Fleet theme](packages/theme/README.md) and reuse its semantic tokens, styles and existing UI components, including `FleetHeader` in `apps/client/src/FleetHeader.tsx`. Import `@fleet/theme/theme.css` before page-specific CSS. If the theme does not fit a new need, extend its semantic tokens or shared UI variants and document the change instead of creating local duplicates. Page-specific layout and feature styles may remain local.

Preserve accessibility, including keyboard focus and readable contrast, and verify affected interfaces at desktop and mobile sizes. Update the theme documentation when shared tokens, variants or usage change. This guidance applies to the shared web and Tauri client; it does not prescribe Cloudflare-hosted UI or native platform style imports.

## [GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow)

[GitHub Docs](https://docs.github.com/en/get-started/using-github/github-flow), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):

> - [Create a branch](https://docs.github.com/en/get-started/using-github/github-flow#create-a-branch)
> - [Commit and push your changes to your branch.](https://docs.github.com/en/get-started/using-github/github-flow#make-changes)
> - [Create a pull request](https://docs.github.com/en/get-started/using-github/github-flow#create-a-pull-request)
> - [Merge your pull request](https://docs.github.com/en/get-started/using-github/github-flow#merge-your-pull-request)
