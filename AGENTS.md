<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Keep review export working when changing the UI

- Read `docs/review-export-contract.md` before changing pages, dialogs, tabs, or their loading states.
- Preserve the documented `data-review`, `data-testid`, panel IDs, and `aria-controls` relationships when renaming copy/CSS or moving controls. Transfer the hooks to replacement elements; do not remove them as unused styling.
- Keep strong export checks limited to the currently documented core entry points. When changing one of those reviewed entry points, update the review contract, exporter, and tests together; do not silently omit a retained check or bypass a missing control with a forced click.
- Run `npm run test:export-ui` after changing the exporter or these hooks. After a UI redesign, run `npm run export:check` against the newly built application; for an isolated running instance use `npm run export:check -- --url http://127.0.0.1:PORT`. The default command can build and restart the desktop application. Also run a full review export for layout/coverage changes and inspect the report.
