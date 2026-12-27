---
title: Send to your agent
description: Copy a Markdown prompt, send it to a local Claude Code or Codex session, view its chat, or download it with matching screenshot files.
---

Choose **This page** or **All pages** before sharing. The selected scope controls which comments appear in the prompt, the direct send, and the download. **All pages** is the default.

## Send to Agent

**Send to Agent** is for desktop users who already run Claude Code or OpenAI Codex CLI. It copies the prompt, injects it into the running CLI session, and deletes the sent comments only after the local bridge accepts them.

1. Start the agent in the project where you want it to work, then start the bridge:

   **Claude Code:**

   ```sh
   npm run agent:bridge
   ```

   **Codex CLI (0.163 or later):**

   ```sh
   npm run agent:bridge -- --provider codex
   ```

   Codex interactive TUI sessions run through the local app-server daemon (`$CODEX_HOME/app-server-control/app-server-control.sock`). Start Codex normally so that daemon is available; if it is not running, run `codex app-server daemon start`. The bridge reads that session's rollout transcript from `$CODEX_HOME/sessions`.
2. The bridge prints a local URL and token. It finds a running session for the current directory by default; use `--session <name|id|pid|path>` when more than one session is available. The token is stored in `~/.anmerko/bridge-token` with owner-only permissions.
3. In Anmerko+, open **Settings → Agent Bridge**, paste the URL and token, and choose **Save Bridge**. The status shows the connected session.
4. Choose the scope, then choose **Send to Agent**.

The bridge listens only on `127.0.0.1`. The extension sends the prompt to that loopback address; it does not send it to the developer or another remote service. The bridge passes the prompt to your existing Claude Code or Codex session, which may then use its normal model connection under your own account.

If copying fails, the prompt is not sent and comments are kept. If the bridge is unavailable or rejects the prompt, the prompt remains on your clipboard and comments are kept, so you can retry. Screenshot images are not sent through the bridge; use the ZIP below when the agent needs them. The website demo cannot use **Send to Agent** because it cannot reach a local bridge.

## View the chat

With the bridge configured, open the **Chat** tab in anmerko to follow the running session's conversation alongside your comments. It reads the session transcript through the local bridge and adds new messages while the tab is open. It never starts or replaces a Claude Code or Codex session; keep typing in your terminal.

The message box at the bottom grows as you type and sends to the same running session. Press **Enter** to send or **Shift+Enter** for a new line. Sending from Chat injects the message into the session like **Send to Agent**, but does not touch your saved comments.

Assistant text renders common Markdown formatting such as bold, italics, inline code, fenced code blocks, lists, and links. Edit, MultiEdit, and Write tool calls expand into unified diffs with line numbers, red removed lines, and green added lines. Bash tool calls expand into a terminal-style `$ command` block with the description as their summary; other tools keep their summary and input cards.

A small dot beside **Chat** reflects session activity: static blue for in progress, orange for needs input, green for a finished turn you have not viewed since it completed, and grey for idle, viewed, or unavailable status. The indicator reads the CLI's local session status and transcript turn markers, which are private and may vary by CLI version.

The chat view shows user and assistant text plus tool-call names and summaries. Permission prompts, menus, spinners, and other terminal UI are not shown, and raw tool results are omitted. When the bridge switches to a different session, the chat resets to that session's transcript. If the bridge is not configured, Chat explains how to open **Settings → Agent Bridge**.

## Copy a prompt

Open the arrow menu beside **Send to Agent** and choose **Copy Prompt** to copy Markdown containing your saved feedback, page URLs, and captured context. Paste it into your agent chat. The website demo shows **Copy Prompt** directly because it cannot reach a local bridge.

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
