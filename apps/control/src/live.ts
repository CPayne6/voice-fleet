import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';

export function attachLive(server: HttpServer, verify?: (token: string) => Promise<string>): Server {
  const io = new Server(server, { serveClient: false });
  io.use(async (socket, next) => {
    const origin = socket.handshake.headers.origin;
    const host = socket.handshake.headers.host;
    if (origin) {
      try {
        const parsed = new URL(origin);
        if (!host || parsed.host.toLowerCase() !== host.toLowerCase() || !['https:', 'http:'].includes(parsed.protocol)) {
          return next(new Error('Invalid origin'));
        }
      } catch {
        return next(new Error('Invalid origin'));
      }
    }
    if (!verify) return next(); // Bootstrap restricts this mode to loopback.
    const token = socket.handshake.headers['cf-access-jwt-assertion'];
    if (typeof token !== 'string') return next(new Error('Authentication required'));
    try {
      await verify(token);
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { exp?: unknown };
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) {
        return next(new Error('Invalid expiry'));
      }
      const expire = () => {
        const remaining = payload.exp as number;
        const delay = remaining * 1000 - Date.now();
        if (delay <= 0) socket.disconnect(true);
        else timer = setTimeout(expire, Math.min(delay, 2147483647));
      };
      let timer: ReturnType<typeof setTimeout>;
      expire();
      socket.once('disconnect', () => clearTimeout(timer));
      next();
    } catch {
      next(new Error('Authentication failed'));
    }
  });
  return io;
}
