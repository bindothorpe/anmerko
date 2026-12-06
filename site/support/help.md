Collect website comments and screenshots with anmerko, then copy, export, or send them to your AI agent.

## Get started

1. Open a website and click **Extensions → anmerko**.
2. Choose **Select Element** or **Take Screenshot**, then save your feedback.
3. Choose **This page** or **All pages** (**All pages** is the default), then copy, export, or — with the optional local bridge — send.

## Common problems

- **Will not open:** settings, extension stores, and PDF viewers are protected. Refresh websites after updating anmerko.
- **Missing comments:** try **All pages** and the original browser profile/installation. Page scope matches the exact URL.
- **Copy fails or images are missing:** download **Markdown + Images**, extract the ZIP, and copy from `comments.md`. Attach PNGs separately.
- **Send to Agent fails:** run `npm run agent:bridge` in the Claude Code project, then save its URL and token under **Settings → Agent Bridge**. Check the bridge terminal for the current token and session.
- **Save fails:** keep the draft open, export saved feedback, free storage by deleting comments, and retry.

Export before uninstalling or changing installations.

Read the [privacy policy](/support/privacy/) for details about stored data and permissions.

Follow the [installation guide for your browser](https://anmerko.com/docs/install/). Chrome/Edge ZIP installation is desktop-only; Firefox uses the signed XPI on desktop or Android.
