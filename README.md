# kaiwai

little site for kai to plan dates with me 💕

react + vite on github pages, cloudflare worker + d1 in `worker/` for storing dates and serving the calendar feed.

## dev

run `npm run dev` inside `worker/` (pin is in `worker/.dev.vars`) and `npm run dev` in the root.

## deploy

`npm run deploy` in `worker/` for the api, `npm run deploy` in the root for github pages.
