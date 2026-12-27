---
title: Settings
description: Choose appearance, component context, deletion confirmation, the agent bridge, and a prompt introduction.
---

Open the gear button beside the comment count in the **Comments** tab. Saved settings apply across tabs in this browser profile.

## Appearance

Choose **Light** (default) or **Dark** for anmerko's panels.

![Current anmerko settings beside Salad Recipe Finder](/screenshots/05-settings.png)

## Preferences

- **Show individual comment deletion confirmation** (on by default).
  - Turn it off for immediate individual deletion.
  - **Delete All Comments** always asks for confirmation.
- **Capture component context** (off by default).
  - Enable it to add a component-name hint to new element comments when the website exposes supported React, Vue, Angular, or Preact metadata.
  - Applies across tabs in this browser profile.
  - Names can reveal application structure. Vue's inferred names may match source filename basenames, although anmerko does not read source files or paths. Review the hint before sharing it.
  - **Remove component hint** removes it from the current draft; Save keeps that change and Cancel discards it. Turning capture off stops new lookups and retains hints already saved with comments.
  - The website demo shows **Requires the extension** because it cannot collect component context. See [component hints](/docs/usage/inline-comments/#component-hints) for framework limits.

## Agent Bridge

**Send to Agent** needs a local bridge between the extension and a running Claude Code or Codex CLI session.

- Run `npm run agent:bridge` in the project where Claude Code is running, or `npm run agent:bridge -- --provider codex` for Codex CLI 0.163+. It prints a local URL and a token.
- The provider is selected by the bridge flag; the extension URL and token fields stay the same.
- Paste both into **Bridge URL** and **Bridge token**, then choose **Save Bridge**. The status shows the connected session or the error.
- **Save Bridge** verifies the connection. A failed check still saves the values, so you can start or fix the bridge and retry without re-entering them.
- The bridge listens only on `127.0.0.1` and stores its token in `~/.anmerko/bridge-token` with owner-only permissions. The token is also saved in this browser profile; remove it from the field and save to stop using the bridge.
- The extension requests loopback host access for this feature. It does not contact a remote service.
- The same bridge powers the read-only **Chat** tab; see [Send to Agent](/docs/send-to-your-agent/#send-to-agent).
- The website demo hides this section and cannot use **Send to Agent**.

See [Send to Agent](/docs/send-to-your-agent/#send-to-agent) for the full flow and failure behavior.

## Prompt Preamble

Edit the introduction and click **Save Preamble**. Markdown is supported; an empty field omits it. **Restore Default** restores:

> Comments collected with anmerko. Page URLs and captured context are listed with each comment.

Copy and ZIP exports use the last saved preamble. Failed saves retain your edits. Save before closing or refreshing; layout changes keep unfinished edits while the document stays open.
