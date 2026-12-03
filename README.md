# Free Slack Emoji Generator

Describe an emoji in plain English, get a 128×128 PNG ready to upload to Slack.

Built with Next.js 15 App Router + Anthropic's Claude (Opus-class model) generating inline SVG that the browser rasterizes.

## Local dev

```bash
cp .env.example .env.local
# fill in your ANTHROPIC_API_KEY from console.anthropic.com

npm install
npm run dev
```

Open http://localhost:3000.

## Deploy

Push to GitHub, import the repo on Vercel, add `ANTHROPIC_API_KEY` as an env var, deploy.

## How it works

- `app/page.tsx` — all UI (generator view, workspaces view, modal, popover)
- `app/api/generate/route.ts` — POST endpoint that calls Claude Messages API with the house system prompt
- Workspaces are stored in `localStorage` per browser; no accounts, no backend state
