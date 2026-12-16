import { EventEmitter } from 'node:events';

export interface RealtimeEvent {
  orgId: string;
  type: string;
  data: unknown;
  at: number;
}

const bus = new EventEmitter();
bus.setMaxListeners(0);

export function publish(orgId: string, type: string, data: unknown, at: number): void {
  bus.emit('event', { orgId, type, data, at } satisfies RealtimeEvent);
}

export function subscribe(orgId: string, handler: (ev: RealtimeEvent) => void): () => void {
  const wrapped = (ev: RealtimeEvent) => {
    if (ev.orgId === orgId) handler(ev);
  };
  bus.on('event', wrapped);
  return () => bus.off('event', wrapped);
}