# KaiWai 💕

A tiny app for Kai to plan dates with me.

- **App:** React + Vite, hosted on GitHub Pages
- **Backend:** Cloudflare Worker + D1 (in [`worker/`](worker/)). It stores the dates and serves a live calendar feed.
- **Privacy:** the app asks for a PIN once per device. The calendar feed uses a separate long secret token in its URL.

## One-time setup (≈10 min)

You need a free Cloudflare account: https://dash.cloudflare.com/sign-up

```powershell
cd worker
npm install
npx wrangler login                 # opens the browser to sign in
npx wrangler d1 create kaiwai      # copy the printed database_id into wrangler.toml
npm run db:init:remote             # creates the table
npx wrangler secret put PIN        # type the PIN you two will use
npx wrangler secret put FEED_TOKEN # paste a long random string (see below)
npm run deploy                     # prints https://kaiwai.<you>.workers.dev
```

Make a random feed token:

```powershell
node -e "console.log(crypto.randomUUID().replaceAll('-',''))"
```

Then point the app at the worker. Create `.env.production` in the project root:

```
VITE_API_URL=https://kaiwai.<you>.workers.dev
```

Then publish the app:

```powershell
cd ..
npm run deploy
```

## Using it

- Open https://saschakovac.github.io/kaiwai/ and enter the PIN. Kai plans dates there, and you see them on the same page.
- **Calendar feed:** tap "📅 Put all our dates in your calendar" and pick iPhone/Mac or Google. You subscribe once, and new or cancelled dates sync on their own. iPhone checks about every hour; Google can take up to about a day.
- Changing the PIN: `npx wrangler secret put PIN` again.
- If the feed link leaks: set a new `FEED_TOKEN`, then re-subscribe.

## Local development

```powershell
cd worker; npm run db:init:local; npm run dev   # API on http://localhost:8787 (PIN 1234 from .dev.vars)
npm run dev                                     # in another terminal, from the root
```
