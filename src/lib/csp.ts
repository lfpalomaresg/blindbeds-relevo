/**
 * CSP de Relevo con nonce (2026-12-16).
 *
 * Antes solo se declaraba `frame-ancestors 'none'`: no protegía frente a XSS.
 * Ahora cada respuesta de página lleva una política estricta con un nonce
 * generado por petición; Next aplica el nonce a sus propios scripts y
 * `'strict-dynamic'` deja cargar los chunks que esos scripts crean.
 *
 * `style-src` mantiene `'unsafe-inline'` a propósito: la app usa atributos
 * `style` de React y quitarlos rompería estilos sin ganar seguridad real
 * (un XSS de estilo no ejecuta código).
 */
export function buildCsp(nonce: string, isDev: boolean, supabaseUrl?: string): string {
  const supabase = "https://*.supabase.co";
  const script = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
  if (isDev) script.push("'unsafe-eval'"); // React en modo desarrollo

  const connect = ["'self'", supabase, "wss://*.supabase.co"];
  const base = (supabaseUrl || "").trim().replace(/\/$/, "");
  if (base.startsWith("https://") && !connect.includes(base)) connect.push(base);

  return [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    // Las fotos de los partes llegan por URL firmada del bucket de Supabase.
    `img-src 'self' data: blob: ${supabase}`,
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
