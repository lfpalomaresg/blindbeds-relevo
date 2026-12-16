import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { hasSupabaseEnv, isPublicPath } from "@/lib/auth-paths";
import { buildCsp } from "@/lib/csp";

/**
 * Proxy de autenticación (Next 16: sustituye a `middleware.ts`).
 * Fallo cerrado: solo pasan las rutas públicas o las peticiones con usuario
 * verificado por Supabase. Si falta configuración, también se corta.
 */
export async function proxy(request: NextRequest) {
  // Nonce por petición: Next lo aplica a sus scripts y `strict-dynamic` deja
  // cargar los chunks que esos scripts crean. Se pone también en la request
  // (header que lee Next) y en todas las respuestas.
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development", process.env.NEXT_PUBLIC_SUPABASE_URL);
  request.headers.set("x-nonce", nonce);
  request.headers.set("Content-Security-Policy", csp);
  const withCsp = (res: NextResponse): NextResponse => {
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };

  if (isPublicPath(request.nextUrl.pathname)) {
    return withCsp(NextResponse.next({ request }));
  }

  if (!hasSupabaseEnv()) {
    return withCsp(NextResponse.redirect(new URL("/login?error=config", request.url)));
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return request.cookies.getAll(); },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  let user: { id: string } | null = null;
  try {
    const { data, error } = await supabase.auth.getUser();
    user = error ? null : data.user;
  } catch {
    user = null;
  }

  if (!user) {
    return withCsp(NextResponse.redirect(new URL("/login", request.url)));
  }

  return withCsp(response);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
