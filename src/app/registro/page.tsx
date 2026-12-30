import React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import referenceCatalogs from "@/lib/erp/reference-catalogs.json";
import {
  ClientRegistrationForm,
  type GeoCatalogs,
} from "@/components/registro/ClientRegistrationForm";
import { InverseDot } from "@/components/brand/BrandWordmark";

export const metadata: Metadata = {
  title: "Registro de Clientes",
  description:
    "Registrá tus datos generales y fiscales en MiniSistema para emitir presupuestos o comenzar a facturar.",
};

export default function RegistroClientesPage() {
  const rawCats = referenceCatalogs.catalogs as {
    paises?: Array<{ nombre: string }>;
    provincias?: string[];
    localidadesPorProvincia?: Record<string, Array<{ nombre: string; cp?: string }>>;
  };

  const catalogs: GeoCatalogs = {
    paises: (rawCats.paises || []).map((p) => p.nombre),
    provincias: rawCats.provincias || ["CÓRDOBA"],
    localidadesPorProvincia: rawCats.localidadesPorProvincia || {},
  };

  return (
    <div className="ms-tapiz-bg flex min-h-dvh flex-col text-[var(--color-blanco)]">
      <header className="sticky top-0 z-30 border-b border-[var(--color-blanco)]/10 bg-[var(--color-petroleo)]/95 py-4 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            href="/"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--color-blanco)]/20 bg-[var(--color-blanco)]/5 px-4 text-xs font-bold text-[var(--color-blanco)] transition-colors hover:border-[var(--color-menta)] hover:text-[var(--color-menta)]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver al sitio</span>
          </Link>

          <Link href="/" aria-label="MiniSistema — Inicio">
            <img
              src="/brand/header-isologotipo.png"
              alt="minisistema. SISTEMAS A MEDIDA"
              width={200}
              height={46}
              className="h-9 w-auto object-contain"
            />
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
        <div className="mb-8 text-center">
          <h1 className="text-3xl font-extrabold tracking-tight text-[var(--color-blanco)] sm:text-4xl">
            Registro de{" "}
            <span className="text-[var(--color-menta)]">
              Clientes
              <InverseDot fromColor="menta" />
            </span>
          </h1>
          <p className="mt-2.5 text-sm sm:text-base text-[var(--color-blanco)]/85">
            Dejanos tus datos generales y fiscales para emitir un presupuesto o comenzar a facturar
            <InverseDot fromColor="blanco" />
          </p>
        </div>

        <ClientRegistrationForm catalogs={catalogs} />
      </main>
    </div>
  );
}
