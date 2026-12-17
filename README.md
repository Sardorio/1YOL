# 1YOL

1YOL is a Telegram bot for sharing routes and using a shared map pin as a pickup point or destination. It parses map links, builds navigator links, supports Russian and Uzbek, and includes tools for Telegram groups. The bot runs on Cloudflare Workers with D1 storage.

## Test locally

Use Node.js 24 or newer. Run `npm test` to check the route, map-link, and bot logic. To run a disposable local Worker, install development dependencies with `npm ci`, initialize the local database with `npm run db:init:local`, and start the Worker with `npm run dev`. The included configuration is for a local database only.

This release omits production deployment configuration, credentials, and databases. To connect your own test bot, use your own Telegram bot credentials, never a token copied into source control.

## License

MIT. See [LICENSE](LICENSE).
