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

**Send to Agent** needs the desktop extension, a local bridge, and a running Claude Code CLI session on the same machine.

1. In the project directory, run `npm run agent:bridge`. Keep it running.
2. Open **Settings → Agent Bridge**, paste the printed URL and token, and choose **Save Bridge**.
3. If the status says the token is incorrect, copy the current token from the bridge terminal. If it says the bridge is unreachable, confirm the bridge is still running and the URL port matches.
4. If no session is found, start Claude Code in that directory. With several sessions, restart the bridge with `--session <name|id|pid>`.
5. Unpacked Chrome/Edge installs and Firefox updates can leave the loopback host permission ungranted. Open the extension's details or site-access settings and allow `127.0.0.1` and `localhost`.

A failed send keeps your comments and leaves the prompt on the clipboard. A successful send deletes only the comments that were sent. Screenshot images are not sent through the bridge; use **Download Markdown + Images** when the agent needs them. The website demo cannot use **Send to Agent**.

## Saving fails

Keep the draft open. Export saved feedback before deleting comments to free storage, then retry. Save successfully before closing or refreshing.

## Screenshot selection disappears

Changing tabs or viewport size cancels capture. Reposition the page and try again.

A full-page screenshot scrolls the page for you. Keep the tab in view and leave the page alone until the comment editor opens.
