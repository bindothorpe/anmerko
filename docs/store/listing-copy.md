# anmerko listing copy and review kit

This is ready-to-enter draft copy for the existing Chrome Web Store and Firefox Add-ons records. Keep the real IDs and URLs in `listings.json` until the dashboards return verified replacements.

## Shared fields

| Field | Copy |
| --- | --- |
| Product name | anmerko |
| Short description | Attach comments to webpage elements or screenshots, send them to your AI agent, and follow the live chat. |
| Firefox summary | Mark up websites with element comments, screenshot comments, and page-wide feedback. Copy or export a structured prompt, or send it to a local Claude Code or Codex session. |
| Single purpose | Collect feedback about a webpage and prepare that feedback for the user to share with an AI agent. |
| Homepage | `https://anmerko.com` |
| Support | `https://anmerko.com/support/` |
| Privacy | `https://anmerko.com/support/privacy/` |
| Release note | anmerko is available for Chrome, Edge, and Firefox. Visit anmerko.com for installation instructions and documentation. |

### Detailed description

Turn website feedback into a clear brief for your AI agent.

With anmerko, you can attach comments to webpage elements, capture a region or the full page and comment on the image, or leave feedback about the whole page. Review your notes, copy a structured prompt, export your feedback with its screenshots, send the prompt to a running local Claude Code or Codex session, and follow that session's chat in the extension.

- Point to the element that needs attention.
- Add screenshot comments when visual context matters.
- Collect page-wide feedback alongside specific comments.
- Keep comments and settings in your browser profile until you delete them.
- Share only when you choose to copy, export, or send.
- Send to Agent uses an optional local bridge on `127.0.0.1`; screenshots still use the ZIP export.
- The Chat tab reads the selected Claude Code or Codex session's local transcript through the same bridge and can send a message to it; it never starts a separate session. The bridge selects the provider with `--provider claude` (default) or `--provider codex`.

## Reviewer fields

**Product note:** anmerko stores feedback locally and shares it only through explicit copy, export, or Send to Agent actions. Send to Agent and its Chat view are optional and contact only a user-run loopback bridge; they are not enabled until the user saves a bridge token. The package adds loopback host permissions for that feature. The package, documentation, listing assets, and support URLs use the current product name.

**Smoke test:** Open a normal HTTPS page. Activate anmerko, save an element comment, capture a region and comment on it, and add page-wide feedback. Inspect the combined prompt, copy or export it, reopen Settings, and follow the support and privacy links in the store listing. Without a configured local bridge, **Send to Agent** prompts for setup and does not send feedback.

**Permissions and privacy:**

| Permission | Reviewer explanation |
| --- | --- |
| `activeTab` | Access the current website after the user activates the extension. |
| `scripting` | Add the annotation interface to the activated website. |
| `storage` | Save comments and settings in the current browser profile. |
| `clipboardWrite` | Copy the structured prompt for Copy Prompt and Send to Agent. |
| `sidePanel` | Open the Chrome or Edge sidebar. |
| `http://127.0.0.1/*`, `http://localhost/*` | Reach the optional local agent bridge after the user saves its URL and token. |

The extension requests no persistent all-sites permission. Loopback host access is the only host permission and cannot read ordinary websites. It makes no analytics, AI, or cloud-sync requests; the optional local bridge passes an explicitly sent prompt to the user's own Claude Code or Codex session. Its required Firefox data-collection declaration remains `none` only while that statement matches the submitted package and dashboard answers.

## Chrome Web Store entry

Update the existing item `oligkkknbmklalfnkipmheifammnpgpo` by default. Enter the shared name, description, purpose, URLs, privacy answers, reviewer note, five current screenshots, icon, promo tile, and any locale fields actually present in the dashboard. Keep the verified-website field on its current real value until `https://anmerko.com` is live and verified. Do not enable a website CTA until the public listing shows anmerko and the submitted version.

## Firefox Add-ons entry

Keep the registered GUID recorded in `listings.json`. Use the verified `anmerko` name, slug, and canonical URL. Select desktop and Android compatibility only with the matching installation evidence. Do not cancel or replace an unrelated pending review.

For listed version `V`, attach `anmerko-V-firefox-source.zip`. For the website/unlisted version `V.1`, attach `anmerko-V.1-firefox-source.zip`. In each reviewer note, replace the placeholders with the exact submitted version and archive filename. The reviewer should extract that archive and use:

```text
Build with Node.js 24 or later from the extracted source archive root:
npm ci
RELEASE_VERSION=<exact submitted version> npm run build:firefox

The resulting dist-firefox directory is the submitted extension. esbuild bundles TypeScript and embeds panel.css without minifying or obfuscating it. Review the source archive matching this submission. The listed V and website/unlisted V.1 variants are distinct packages. The unlisted package has no custom update URL; users update it manually in the same Firefox profile.
```

Confirm the commands against the source archive receipt before entry. Never substitute one variant's source archive for the other.
