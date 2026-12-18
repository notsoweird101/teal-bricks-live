// Client for the optional local Material Maker bridge (bridge/server.mjs).
import type { Manifest, Values } from './types';

export interface BridgeStatus {
  ok: boolean;
  materialMaker: string | null;
  materialMakerVersion: string | null;
  ptex: string;
  watching: boolean;
  state: 'idle' | 'exporting' | 'baking' | 'error';
  message?: string;
}

export interface LiveShaderEvent {
  chunk: string;
  manifest: Manifest;
  seconds: number;
  reason: string;
  at: string;
}

const CANDIDATES = ['', 'http://127.0.0.1:5310'];

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 2000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

export class BridgeClient {
  base: string | null = null;
  status: BridgeStatus | null = null;
  private source: EventSource | null = null;
  onStatus: (s: BridgeStatus | null) => void = () => {};
  onShader: (e: LiveShaderEvent) => void = () => {};

  async connect(): Promise<boolean> {
    const pageIsHttp = location.protocol === 'http:' || location.protocol === 'https:';
    for (const base of CANDIDATES) {
      if (base === '' && !pageIsHttp) continue;
      try {
        const res = await fetchWithTimeout(`${base}/bridge/status`);
        if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) continue;
        const status = (await res.json()) as BridgeStatus;
        if (!status.ok) continue;
        this.base = base;
        this.setStatus(status);
        this.subscribe();
        return true;
      } catch {
        /* try the next candidate */
      }
    }
    this.base = null;
    this.setStatus(null);
    return false;
  }

  private setStatus(s: BridgeStatus | null) {
    this.status = s;
    this.onStatus(s);
  }

  private subscribe() {
    this.source?.close();
    const es = new EventSource(`${this.base}/bridge/events`);
    es.addEventListener('status', (e) => this.setStatus(JSON.parse((e as MessageEvent).data)));
    es.addEventListener('shader', (e) => this.onShader(JSON.parse((e as MessageEvent).data)));
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) this.setStatus(null);
    };
    this.source = es;
  }

  private async post(path: string, body: unknown, ms = 600_000): Promise<Response> {
    if (this.base === null) throw new Error('Material Maker bridge is not connected');
    const res = await fetchWithTimeout(
      `${this.base}${path}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      ms,
    );
    if (!res.ok) throw new Error((await res.text()) || `${res.status} ${res.statusText}`);
    return res;
  }

  /** Ask Material Maker itself to bake the current settings (its Blender export target). */
  async bake(req: { variant: string; values: Values; size: number }): Promise<{ blob: Blob; seconds: number }> {
    const res = await this.post('/bridge/bake', req);
    return { blob: await res.blob(), seconds: Number(res.headers.get('x-mm-seconds') ?? 0) };
  }

  async save(req: { variant: string; values: Values }): Promise<{ path: string }> {
    return (await this.post('/bridge/save', req, 20_000)).json();
  }

  async open(): Promise<void> {
    await this.post('/bridge/open', {}, 20_000);
  }
}
