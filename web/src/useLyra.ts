// All app state, kept in step with the server so every device shows the same thing.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { api, errorText, UNPAIRED_EVENT } from './api.ts';
import { timeZone, uuid } from './format.ts';
import { forgetSnapshot, loadSnapshot, saveSnapshot } from './offline.ts';
import { DEFAULT_COOKED } from '../../server/src/cooked.ts';
import type { Catalog, Device, Message, Pending, Photo, ServerEvent, Snapshot } from './types.ts';

export type Status = 'loading' | 'ready' | 'unpaired' | 'offline';

type Data = Omit<Snapshot, 'device'> & { device: Device | null };
type Change = ServerEvent | { type: 'snapshot'; state: Snapshot };

const EMPTY: Data = {
  device: null, messages: [], tasks: [], busy: false,
  keys: { mistral: null, openrouter: null },
  spend: { spent: 0, cap: null },
  logos: { mistral: null, openrouter: null },
  ringing: null, upcomingCalls: [], pushKey: '', memories: [], pendingMemories: [], autoMemory: 'on', proposals: [],
  routines: { reminders: { on: true, lead: 30 }, dailyCall: { on: false, time: '08:00' } },
  cooked: DEFAULT_COOKED, spaces: [], activeSpace: null,
};

function upsert(list: Message[], message: Message): Message[] {
  const index = list.findIndex((m) => m.id === message.id);
  if (index >= 0) return list.with(index, message);
  return [...list, message].sort((a, b) => a.seq - b.seq);
}

function reduce(data: Data, change: Change): Data {
  switch (change.type) {
    case 'snapshot': return change.state;
    case 'message': return { ...data, messages: upsert(data.messages, change.message) };
    case 'message_removed': return { ...data, messages: data.messages.filter((m) => m.id !== change.id) };
    case 'cleared': return { ...data, messages: [] };
    case 'busy': return { ...data, busy: change.busy };
    case 'tasks': return { ...data, tasks: change.tasks };
    case 'spend': {
      const { type: _type, ...spend } = change;
      return { ...data, spend: { ...data.spend, ...spend } };
    }
    case 'keys': return { ...data, keys: change.keys };
    case 'calls': return { ...data, upcomingCalls: change.upcoming };
    case 'memories': return { ...data, memories: change.memories, pendingMemories: change.pending ?? data.pendingMemories };
    case 'proposal': {
      const others = data.proposals.filter((p) => p.id !== change.proposal.id);
      return { ...data, proposals: [change.proposal, ...others].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50) };
    }
    case 'routines': return { ...data, routines: change.routines };
    case 'cooked': return { ...data, cooked: change.cooked };
    case 'spaces': return { ...data, spaces: change.spaces, activeSpace: change.activeSpace };
    case 'call': {
      const { call, upcoming } = change;
      const ringing = call.status === 'ringing' ? call : data.ringing?.id === call.id ? null : data.ringing;
      return { ...data, ringing, upcomingCalls: upcoming };
    }
    default: return data;
  }
}

export function useLyra() {
  const [status, setStatus] = useState<Status>('loading');
  const [data, dispatch] = useReducer(reduce, EMPTY);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]);
  const [devicesRevision, setDevicesRevision] = useState(0);
  const [automationsRevision, setAutomationsRevision] = useState(0);
  const [vaultRevision, setVaultRevision] = useState(0);
  const [schoolRevision, setSchoolRevision] = useState(0);
  const [callsRevision, setCallsRevision] = useState(0);
  const [calendarRevision, setCalendarRevision] = useState(0);
  /** When the copy being shown was saved, while the server cannot be reached. Null when it is live. */
  const [stale, setStale] = useState<number | null>(null);
  const [session, setSession] = useState(0);
  const queue = useRef(Promise.resolve());

  const loadCatalog = useCallback(
    () => api<Catalog>('GET', '/api/models').then(setCatalog).catch(() => {}),
    [],
  );

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | null = null;
    let timer: number | undefined;
    let delay = 1000;
    let generation = 0;
    /** Whether this session has heard from the server yet, and whether a saved copy is being shown meanwhile. */
    let loaded = false;
    let showingCopy = false;
    // Events that arrive while a snapshot is loading are replayed on top of it.
    let held: ServerEvent[] | null = null;

    const apply = (event: ServerEvent) => {
      if (event.type === 'models') return void loadCatalog();
      if (event.type === 'devices') return setDevicesRevision((n) => n + 1);
      if (event.type === 'automations') return setAutomationsRevision((n) => n + 1);
      if (event.type === 'vault') return setVaultRevision((n) => n + 1);
      if (event.type === 'school') return setSchoolRevision((n) => n + 1);
      if (event.type === 'calendar') return setCalendarRevision((n) => n + 1);
      // The call history refetches when a call starts, ends or is removed.
      if (event.type === 'call' || event.type === 'calls') setCallsRevision((n) => n + 1);
      if (event.type === 'message' && event.message.clientId) {
        const { clientId } = event.message;
        setPending((list) => list.filter((p) => p.clientId !== clientId));
      }
      dispatch(event);
    };

    const sync = async () => {
      const mine = ++generation;
      held ??= [];
      let state: Snapshot | null = null;
      try {
        state = await api<Snapshot>('GET', '/api/state');
      } finally {
        if (!stopped && mine === generation) {
          if (state) dispatch({ type: 'snapshot', state });
          const replay = held ?? [];
          held = null;
          replay.forEach(apply);
        }
      }
      if (stopped) return;
      loaded = true;
      showingCopy = false;
      setStale(null);
      setStatus('ready');
      await loadCatalog();
    };

    const retryLater = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(start, delay);
      delay = Math.min(delay * 2, 15_000);
    };

    const connect = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const next = new WebSocket(`${scheme}://${location.host}/api/ws`);
      socket = next;
      next.onopen = () => {
        delay = 1000;
        setConnected(true);
        sync().catch(() => next.close());
      };
      next.onmessage = (raw) => {
        const event = JSON.parse(raw.data as string) as ServerEvent;
        if (held) held.push(event);
        else apply(event);
      };
      next.onclose = (event) => {
        if (stopped || socket !== next) return;
        socket = null;
        setConnected(false);
        if (event.code === 4001) setStatus('unpaired');
        else retryLater();
      };
    };

    async function start() {
      window.clearTimeout(timer);
      try {
        const { device } = await api<{ device: Device | null }>('GET', '/api/session');
        if (stopped || socket) return;
        if (!device) {
          forgetSnapshot();
          return setStatus('unpaired');
        }
        await sync();
        if (!stopped && !socket) connect();
      } catch {
        if (stopped) return;
        // Nothing loaded yet: show the last copy this device saw, if there is one, rather than a blank screen.
        const saved = loaded || showingCopy ? null : loadSnapshot();
        if (saved) {
          showingCopy = true;
          dispatch({ type: 'snapshot', state: saved.state });
          setStale(saved.savedAt);
          setStatus('ready');
        } else if (!showingCopy) {
          setStatus((current) => (current === 'ready' ? current : 'offline'));
        }
        retryLater();
      }
    }

    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      delay = 1000;
      if (socket) sync().catch(() => {});
      else void start();
    };
    const unpaired = () => {
      forgetSnapshot();
      stopped = true;
      window.clearTimeout(timer);
      socket?.close();
      setStatus('unpaired');
    };

    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener(UNPAIRED_EVENT, unpaired);
    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      socket?.close();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener(UNPAIRED_EVENT, unpaired);
    };
  }, [session, loadCatalog]);

  const deliver = useCallback(async (item: Pending) => {
    const update = (patch: Partial<Pending>) =>
      setPending((list) => list.map((p) => (p.clientId === item.clientId ? { ...p, ...patch } : p)));
    update({ failed: null });
    try {
      for (const photo of item.photos) {
        photo.id ??= (await api<{ id: string }>('POST', '/api/images', photo.blob)).id;
      }
      const { message } = await api<{ message: Message }>('POST', '/api/messages', {
        text: item.text,
        images: item.photos.map((p) => p.id),
        clientId: item.clientId,
        timeZone: timeZone(),
      });
      dispatch({ type: 'message', message });
      setPending((list) => list.filter((p) => p.clientId !== item.clientId));
      window.setTimeout(() => item.photos.forEach((p) => URL.revokeObjectURL(p.preview)), 2000);
    } catch (error) {
      update({ failed: errorText(error) });
    }
  }, []);

  // One at a time, so texts arrive in the order they were written.
  const enqueue = useCallback((item: Pending) => {
    queue.current = queue.current.then(() => deliver(item));
  }, [deliver]);

  const send = useCallback((text: string, photos: Photo[] = []) => {
    const item: Pending = { clientId: uuid(), text, photos, createdAt: Date.now(), failed: null };
    setPending((list) => [...list, item]);
    enqueue(item);
  }, [enqueue]);

  /** Something said on a call. Throws if it can't be sent. */
  const sendSpoken = useCallback(async (text: string) => {
    const { message } = await api<{ message: Message }>('POST', '/api/messages', {
      text, images: [], clientId: uuid(), timeZone: timeZone(), voice: true,
    });
    dispatch({ type: 'message', message });
    return message;
  }, []);

  const discard = useCallback((clientId: string) => {
    setPending((list) => list.filter((p) => p.clientId !== clientId));
  }, []);

  const reload = useCallback(() => {
    setStatus('loading');
    setSession((n) => n + 1);
  }, []);

  // Keep a copy for next time, a moment after things settle.
  useEffect(() => {
    if (status !== 'ready' || stale !== null || !data.device) return;
    const timer = window.setTimeout(() => saveSnapshot(data as Snapshot), 2000);
    return () => window.clearTimeout(timer);
  }, [data, status, stale]);

  const model = catalog?.groups.flatMap((g) => g.models).find((m) => m.key === catalog.selected) ?? null;

  return {
    status, connected, stale, catalog, model, pending, devicesRevision, automationsRevision, vaultRevision, schoolRevision, callsRevision, calendarRevision,
    ...data,
    send, sendSpoken, discard, reload, loadCatalog,
    resend: enqueue,
  };
}

export type Lyra = ReturnType<typeof useLyra>;
