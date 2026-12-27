import { mount, OVERLAY_BUILD } from './content';
import { extensionRuntime } from './extension-runtime';
import type { Controller } from './runtime';

const global = globalThis as typeof globalThis & { __anmerko?: Controller };
const hosts = [...document.querySelectorAll<HTMLElement>('anmerko-overlay')];
const currentHost = hosts.find(host => host.dataset.anmerkoBuild === OVERLAY_BUILD);
const staleHosts = hosts.filter(host => host.dataset.anmerkoBuild !== OVERLAY_BUILD);
if (staleHosts.length) {
  if (currentHost) {
    for (const host of staleHosts) host.remove();
  } else {
    // The previous controller belongs to an older build or an invalidated
    // extension context; replace it so stale overlays do not linger.
    try { global.__anmerko?.dispose(); } catch {}
    for (const host of hosts) host.remove();
    delete global.__anmerko;
  }
}
if (!global.__anmerko) {
  for (const host of hosts) host.remove();
  global.__anmerko = mount(extensionRuntime(() => { delete global.__anmerko; }));
}
