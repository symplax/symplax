'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import io from 'socket.io-client';
import { getToken, TOKEN_CHANGED_EVENT } from '@/lib/api';

interface SocketContextType {
  socket: any | null; // Fix for module issues
  isConnected: boolean;
}

const SocketContext = createContext<SocketContextType>({
  socket: null,
  isConnected: false,
});

export const useSocket = () => useContext(SocketContext);

export const SocketProvider = ({ children }: { children: React.ReactNode }) => {
  const [socket, setSocket] = useState<any | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  // Re-run the connection effect whenever the stored token changes, so a login
  // connects and a logout disconnects. Same-tab changes arrive on the custom
  // event; another tab's login or logout arrives on the native storage event.
  const [token, setTokenState] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => setTokenState(getToken());
    sync();
    window.addEventListener(TOKEN_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(TOKEN_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    // The server rejects an unauthenticated handshake, so without a token
    // there is nothing to connect to. This also keeps logged-out marketing
    // pages from opening a socket that could only ever fail.
    if (!token) {
      setSocket(null);
      setIsConnected(false);
      return;
    }

    // Connect directly to the backend server, not through Next.js API rewrites
    // which don't support WebSocket upgrades
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
    const socketUrl = (apiUrl.includes('localhost:3000') || apiUrl.includes('127.0.0.1:3000'))
      ? 'http://127.0.0.1:3001'
      : apiUrl.replace(/\/api\/?$/, '');
    
    const socketInstance = io(socketUrl, {
      // Read at handshake time by the server, which derives the user from it
      // and scopes every room and log stream to that user.
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      reconnectionAttempts: 10,
      timeout: 20000,
    });

    socketInstance.on('connect', () => {
      console.log('Socket connected:', socketInstance.id);
      setIsConnected(true);
    });

    socketInstance.on('disconnect', () => {
      console.log('Socket disconnected');
      setIsConnected(false);
    });

    socketInstance.on('connect_error', (err: any) => {
      console.error('Socket connection error:', err);
      setIsConnected(false);
    });

    socketInstance.on('error', (err: any) => {
      console.error('Socket error:', err);
    });

    setSocket(socketInstance);

    return () => {
      socketInstance.disconnect();
    };
  }, [token]);

  return (
    <SocketContext.Provider value={{ socket, isConnected }}>{children}</SocketContext.Provider>
  );
};
