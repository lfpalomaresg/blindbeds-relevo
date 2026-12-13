"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Cabecera y contenedor de la app, salvo en las pantallas de entrada. El login
 * metía su `min-h-screen` dentro de `main` y salía un recuadro gris flotante con
 * scroll en el móvil; fuera de la app ocupa la pantalla entera.
 */
const BARE_ROUTES = ["/login"];
function isBare(pathname: string) {
  return BARE_ROUTES.includes(pathname) || pathname.startsWith("/auth/");
}

const NAV = [
  { href: "/dashboard", label: "Inicio" },
  { href: "/handover", label: "Relevos" },
  { href: "/tickets/new", label: "Avería" },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";

  if (isBare(pathname)) return <>{children}</>;

  return (
    <>
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <Link href="/dashboard" className="font-bold text-orange-600 text-lg shrink-0">
            Blindbeds Relevo
          </Link>
          <nav className="flex items-center gap-1 sm:gap-3 text-sm">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="px-2 py-2.5 rounded text-gray-600 hover:text-orange-600 hover:bg-orange-50"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="max-w-4xl mx-auto px-4 py-6">{children}</main>
    </>
  );
}
