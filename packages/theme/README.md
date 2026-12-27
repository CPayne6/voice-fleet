# Fleet theme

`@fleet/theme` is a private workspace package for the compact dark Fleet interface. Add `"@fleet/theme": "workspace:*"` to a consumer and import the shared CSS before page styles:

```tsx
import '@fleet/theme/theme.css'
import './page.css'
```

Use the shared tokens such as `--background`, `--panel`, `--line`, `--text`, `--soft`, `--accent` and `--mono` for consistent colors and typography. Use `.button` for primary buttons or links, and `.secondary-button` for secondary actions. Native controls inherit typography and receive a visible keyboard focus outline. Page layout and feature-specific components belong in the consuming app's stylesheet.

In the client, `FleetHeader` in `apps/client/src/FleetHeader.tsx` provides the shared brand and top bar; choose the appropriate link or non-link brand for the page. The theme supplies its `.topbar`, `.header-inner`, `.brand` and `.brand-mark` styles. Add reusable variants and tokens here only when they serve multiple Fleet surfaces; keep page-specific rules local and preserve accessible focus and contrast.

After changes run `pnpm install --frozen-lockfile` and `pnpm test:browser` from the repository root. The browser check covers dashboard and login at desktop and phone widths, including keyboard focus and link/button states; screenshots are written to `artifacts/theme`. The Docker build includes this package through `.dockerignore`; update that allowlist if new runtime theme files are added.

For mobile layouts use `--touch` for generous controls and `.touch-icon` for circular icon buttons. Give each button an accessible name and hide decorative SVGs from assistive technology. Pair with `.button` for a primary action. Use `--accent-panel` with `--text` for outgoing messages. `FleetHeader` accepts optional `identity` content alongside the Fleet mark for a compact conversation title.
