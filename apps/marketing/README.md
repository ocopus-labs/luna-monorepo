# marketing

The public marketing site (Astro 7 + Tailwind CSS v4), statically built to `dist/`.

```bash
pnpm --filter marketing dev        # dev server on :4321
pnpm turbo run build --filter=marketing
pnpm --filter marketing typecheck  # astro check
```

- Pages are in `src/pages/` (product, pricing, about, design partners, per-vertical `for/[slug]`, legal, 404); shared pieces in `src/components/`, copy and lists in `src/data/`, tokens and global styles in `src/styles/global.css`.
- `PRODUCT.md` and `DESIGN.md` hold the positioning and design direction; `docs/plans/` the redesign plan.
- `site` in `astro.config.mjs` is a placeholder until the product name and domain are chosen (see `docs/MONOREPO-PLAN.md`).
