---
title: Troubleshooting
description: Fix page access, missing comments, and save or export problems.
---

## anmerko will not open

Use Chrome, Edge, or Firefox on desktop, or Edge or Firefox for Android, on an HTTP(S) website. Settings, extension stores, and built-in PDF viewers are protected. After updating or reloading anmerko, refresh the website and activate it from your browser's Extensions menu.

## Comments are missing

Choose **All pages**. **This page** matches the full URL, including query strings and fragments. Use the same browser profile and installation; another folder or installation has separate storage.

## Locate cannot find an element

The page may have changed. Your saved comment and captured text remain available; select the current element to create a new comment.

## Copy fails or images are missing

Download **Markdown + Images**, extract the ZIP, and copy from `comments.md`. Attach the PNGs separately.

## Send to Agent fails or is unavailable

**Send to Agent** needs the desktop extension, a local bridge, and a running Claude Code or Codex CLI session on the same machine.

1. In the project directory, run `npm run agent:bridge` for Claude Code, or `npm run agent:bridge -- --provider codex` for Codex. Keep it running.
2. Open **Settings → Agent Bridge**, paste the printed URL and token, and choose **Save Bridge**.
3. If the status says the token is incorrect, copy the current token from the bridge terminal. If it says the bridge is unreachable, confirm the bridge is still running and the URL port matches.
4. If no session is found, start the agent in that directory. With several sessions, restart the bridge with `--session <name|id|pid|path>`.
5. For Codex, use CLI 0.163 or later and keep the normal TUI daemon running (`codex app-server daemon start`). A `--no-daemon` TUI is not reachable. Codex app-server methods are experimental and may change across CLI releases.
5. Unpacked Chrome/Edge installs and Firefox updates can leave the loopback host permission ungranted. Open the extension's details or site-access settings and allow `127.0.0.1` and `localhost`.

A failed send keeps your comments and leaves the prompt on the clipboard. A successful send deletes only the comments that were sent. Screenshot images are not sent through the bridge; use **Download Markdown + Images** when the agent needs them. The website demo cannot use **Send to Agent**.

## Chat is empty or unavailable

The **Chat** tab reads the running Claude Code or Codex session's transcript and sends messages through the same local bridge; it never starts a new session. Check the bridge URL and token under **Settings → Agent Bridge**. If no transcript is found yet, send one prompt in the terminal or from the Chat message box and try again. Permission prompts, menus, and raw tool results are not shown in Chat; use the terminal for those. Slash commands such as `/rename` sent from Chat arrive as ordinary messages to the model and do not run local CLI commands; type them in the terminal instead. The status dot reads private session metadata, so it may stay grey on other CLI versions.

## Saving fails

Keep the draft open. Export saved feedback before deleting comments to free storage, then retry. Save successfully before closing or refreshing.

## Screenshot selection disappears

Changing tabs or viewport size cancels capture. Reposition the page and try again.

A full-page screenshot scrolls the page for you. Keep the tab in view and leave the page alone until the comment editor opens.
