'use client';

import { useEffect, useRef } from 'react';
import { apiCall } from '@/lib/api';
import { chatsKey, loadChats, type Chat } from './agent-model';

/**
 * A workspace's chats, kept on the server. Loads them when the workspace changes,
 * then saves each chat that changed (and deletes each one that went) a moment
 * after the last edit, and at once when the page is left.
 *
 * Chats used to live only in this browser. Any still here are uploaded the first
 * time, then removed from the browser once the server has them all.
 */

const SAVE_AFTER_MS = 800;
const worthSaving = (c: Chat) => c.messages.length > 0;
const v1Key = (ws: string) => `symplax:agent:v1:${ws}`;

export function useChatSync(ws: string, chats: Chat[], onLoaded: (chats: Chat[]) => void) {
  // What the server has, by chat id, as last sent or loaded.
  const saved = useRef(new Map<string, string>());
  // The workspace whose chats are loaded; nothing is saved until they are.
  const ready = useRef<string | null>(null);
  const latest = useRef(chats);
  latest.current = chats;

  useEffect(() => {
    let gone = false;
    ready.current = null;
    (async () => {
      const local = loadChats(ws).chats.filter(worthSaving);
      let merged: Chat[];
      try {
        const server = (await apiCall<{ chats: Chat[] }>(`/assistant/chats?workspace=${encodeURIComponent(ws)}`)).chats;
        const known = new Set(server.map((c) => c.id));
        const missing = local.filter((c) => !known.has(c.id));
        const uploaded = await Promise.all(missing.map((c) => put(ws, c).then(() => true, () => false)));
        if (uploaded.every(Boolean)) {
          try { localStorage.removeItem(chatsKey(ws)); localStorage.removeItem(v1Key(ws)); } catch { /* storage blocked */ }
        }
        merged = [...server, ...missing].sort((a, b) => b.updatedAt - a.updatedAt);
      } catch {
        // Could not reach the server: show what this browser still has, and leave it there.
        merged = local;
      }
      if (gone) return;
      saved.current = new Map(merged.map((c) => [c.id, JSON.stringify(c)]));
      ready.current = ws;
      onLoaded(merged);
    })();
    return () => { gone = true; };
  }, [ws, onLoaded]);

  const flush = (keepalive = false) => {
    if (ready.current !== ws) return;
    const now = new Map(latest.current.filter(worthSaving).map((c) => [c.id, JSON.stringify(c)]));
    for (const [id, json] of now) {
      if (saved.current.get(id) === json) continue;
      saved.current.set(id, json);
      put(ws, JSON.parse(json), keepalive).catch(() => saved.current.delete(id));
    }
    for (const id of [...saved.current.keys()]) {
      if (now.has(id)) continue;
      saved.current.delete(id);
      apiCall(`/assistant/chats/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive }).catch(() => {});
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    const t = setTimeout(() => flushRef.current(), SAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [chats]);

  useEffect(() => {
    const leave = () => flushRef.current(true);
    window.addEventListener('pagehide', leave);
    // Leaving the page within the app needs no keepalive, which caps the body at 64KB.
    return () => { window.removeEventListener('pagehide', leave); flushRef.current(); };
  }, [ws]);
}

function put(ws: string, chat: Chat, keepalive = false) {
  return apiCall(`/assistant/chats/${encodeURIComponent(chat.id)}`, { method: 'PUT', body: JSON.stringify({ workspace: ws, chat }), keepalive });
}
