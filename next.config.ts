import type { NextConfig } from "next";

/**
 * Cabeceras de seguridad para todas las respuestas.
 * - Nadie puede enmarcar la app (clickjacking sobre borrar, cerrar o resolver).
 * - La CSP completa (con nonce por petición) la pone `src/proxy.ts` desde
 *   `src/lib/csp.ts`; aquí no se declara para no tener dos políticas a la vez.
 * - La cámara solo la usa el escáner QR del propio origen.
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  devIndicators: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
