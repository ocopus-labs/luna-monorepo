import { hydrate, mount, type Component } from 'svelte';
import Trail from './Trail.svelte';

/**
 * Hydrates one demo island over the static HTML Astro rendered at build
 * (marketing-brief §3.5). Loaded on demand by src/scripts/site.ts, which
 * queues islands so two never hydrate in the same frame.
 */

type Loader = () => Promise<{ default: Component<Record<string, unknown>> }>;

const LOADERS: Readonly<Record<string, Loader>> = {
  pos: () => import('./PosDemo.svelte') as unknown as ReturnType<Loader>,
  kds: () => import('./KdsDemo.svelte') as unknown as ReturnType<Loader>,
  tables: () => import('./FloorDemo.svelte') as unknown as ReturnType<Loader>,
  qr: () => import('./QrDemo.svelte') as unknown as ReturnType<Loader>,
};

let trailMounted = false;

function mountTrail(): void {
  if (trailMounted) return;
  const host = document.getElementById('order-trail');
  if (!host) return;
  mount(Trail, { target: host });
  trailMounted = true;
}

export async function hydrateDemo(el: HTMLElement): Promise<void> {
  const name = el.dataset.demo ?? '';
  const target = el.querySelector<HTMLElement>('[data-island]');
  const load = LOADERS[name];
  if (!target || !load || el.classList.contains('is-live')) return;
  const { default: Demo } = await load();
  const props = target.dataset.props ? (JSON.parse(target.dataset.props) as Record<string, unknown>) : {};
  hydrate(Demo, { target, props });
  target.removeAttribute('inert');
  el.classList.add('is-live');
  mountTrail();
}
