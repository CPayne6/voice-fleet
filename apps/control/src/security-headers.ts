import helmet from 'helmet';

function livekitSources(value: string | undefined): string[] {
  if (!value || /[?*#]/.test(value)) return [];
  try {
    const url = new URL(value);
    if (url.protocol !== 'wss:' || url.username || url.password || url.pathname !== '/') return [];
    // The browser SDK validates failed WebSocket upgrades over HTTPS at the
    // same signaling host. Neither URL comes from the incoming request.
    return [url.origin, 'https://' + url.host];
  } catch {
    return [];
  }
}

export function securityHeaders(env: NodeJS.ProcessEnv = process.env) {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        baseUri: ["'none'"],
        connectSrc: ["'self'", ...livekitSources(env.LIVEKIT_URL)],
        fontSrc: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'"],
        styleSrc: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
    strictTransportSecurity: env.NODE_ENV === 'production' ? { includeSubDomains: false } : false,
    xFrameOptions: { action: 'deny' },
  });
}
