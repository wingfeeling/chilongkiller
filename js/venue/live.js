// 場地即時連線（WebSocket，斷線會自動重連）。玩家用 role = 'performer'，觀眾用 'spectator'。
import { API_BASE } from '../config.js';

export class VenueLive {
  constructor(venueId, role = 'spectator') {
    const base = API_BASE || location.origin;
    const u = new URL(`/api/venues/${encodeURIComponent(venueId)}/live`, base);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.searchParams.set('role', role);
    this.url = u.toString();
    this.handlers = new Map();
    this.ws = null; this.retry = 600; this.connected = false; this.closed = false;
    this._connect();
  }
  on(type, fn) { this.handlers.set(type, fn); return this; }
  send(msg) {
    if (this.ws && this.ws.readyState === 1) { try { this.ws.send(JSON.stringify(msg)); return true; } catch {} }
    return false;
  }
  close() { this.closed = true; try { this.ws?.close(); } catch {} }
  _emit(type, data) { try { this.handlers.get(type)?.(data); } catch (e) { console.warn(e); } }
  _connect() {
    if (this.closed) return;
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { console.warn(e); this._later(); return; }
    this.ws = ws;
    ws.onopen = () => { this.connected = true; this.retry = 600; this._emit('open'); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m && typeof m.type === 'string') this._emit(m.type, m); };
    ws.onclose = () => { this.connected = false; this._emit('close'); this._later(); };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  _later() {
    if (this.closed) return;
    setTimeout(() => this._connect(), this.retry);
    this.retry = Math.min(this.retry * 2, 8000);
  }
}
