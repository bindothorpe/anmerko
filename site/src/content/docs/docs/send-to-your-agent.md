---
title: Send to your agent
description: Copy a Markdown prompt, send it to a local Claude Code session, or download it with matching screenshot files.
---

Choose **This page** or **All pages** before sharing. The selected scope controls which comments appear in the prompt, the direct send, and the download. **All pages** is the default.

## Send to Agent

**Send to Agent** is for desktop users who already run Claude Code (or want to use the same bridge with their own local agent). It copies the prompt, injects it into a running Claude Code CLI session, and deletes the sent comments only after the local bridge accepts them.

1. In the project where you want the agent to work, start Claude Code and run:

   ```sh
   npm run agent:bridge
   ```

   The bridge prints a local URL and token. It finds a running session for the current directory by default; use `--session <name|id|pid>` when more than one session is running. The token is stored in `~/.anmerko/bridge-token` with owner-only permissions.
2. In anmerko, open **Settings → Agent Bridge**, paste the URL and token, and choose **Save Bridge**. The status shows the connected session.
3. Choose the scope, then choose **Send to Agent**.

The bridge listens only on `127.0.0.1`. The extension sends the prompt to that loopback address; it does not send it to the developer or another remote service. The bridge passes the prompt to your existing Claude Code session, which may then use its normal model connection under your own account.

If copying fails, the prompt is not sent and comments are kept. If the bridge is unavailable or rejects the prompt, the prompt remains on your clipboard and comments are kept, so you can retry. Screenshot images are not sent through the bridge; use the ZIP below when the agent needs them. The website demo cannot use **Send to Agent** because it cannot reach a local bridge.

## Copy a prompt

Choose **Copy Prompt** to copy Markdown containing your saved feedback, page URLs, and captured context. Paste it into your agent chat.

For screenshot comments, use **Download Markdown + Images** and attach the matching image files listed in the copied Markdown.

## Download Markdown and images

When the selected comments include a screenshot, **Download Markdown + Images** appears below the prompt controls. It saves `anmerko-comments.zip`, containing:

- `comments.md`, with the same prompt text
- one matching image for each screenshot comment (PNG, or JPEG for some long full-page screenshots)

Extract the ZIP, give `comments.md` to your agent, and attach the image files alongside it. If **Copy Prompt** fails, use the download option instead.

![anmerko prompt and export controls with Salad Recipe Finder feedback](/screenshots/04-prompt-export.png)

The prompt groups comments by page and includes the saved page title and URL. Inline comments include element context, screenshot comments include the matching filename and capture coordinates, and global comments are marked as applying to the entire page. See the [example prompt](/docs/example-prompt/).

If you enabled [component context](/docs/settings/) and saved a hint with an element comment, both exports include its framework label and component-name path separately from the selector. These are unverified names supplied by the website, not source filenames, source locations, or instructions for the agent. Exports use the saved snapshot; they do not inspect the page again. Review or remove a hint while editing before sharing it.

You can customize the text before the comments under [**Prompt Preamble** in Settings](/docs/settings/#prompt-preamble). Review the prompt and images before sharing them, then review the agent's changes on the website.
