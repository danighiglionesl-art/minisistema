import React from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { ArrowLeft, Trash2 } from "lucide-react";
import {
  enforceOptionBranding,
  ensureBaseMiniSistemaTenant,
  getTenantByHost,
} from "@/lib/erp/tenant-service";
import { DeleteAccountForm } from "@/components/erp/DeleteAccountForm";

export const dynamic = "force-dynamic";

async function resolveDeletionTenant() {
  try {
    const h = await headers();
    const rawHost = h.get("x-forwarded-host") || h.get("host") || "";
    return (await getTenantByHost(rawHost)) || (await ensureBaseMiniSistemaTenant());
  } catch {
    return await ensureBaseMiniSistemaTenant();
  }
}

export async function generateMetadata() {
  const tenant = await resolveDeletionTenant();
  return {
    title: `Eliminar Cuenta — ${tenant.fantasy_name}`,
    description: `Solicitud de eliminación de cuenta y datos personales en ${tenant.fantasy_name}.`,
  };
}

export default async function EliminarCuentaPage() {
  const tenant = await resolveDeletionTenant();
  const brand = enforceOptionBranding(
    tenant.option_type,
    tenant.is_base,
    tenant.branding
  );
  const isCasaNueva = tenant.slug === "casanueva";
  const bgPage = isCasaNueva ? "#0f1116" : brand.primaryHex || "#112D3A";
  const bgCard = isCasaNueva ? "#171a22" : brand.primaryHex || "#112D3A";
  const accent = isCasaNueva ? "#d4a41e" : brand.accentHex || "#56D7A1";
  const logoUrl = isCasaNueva
    ? "/sistema/assets/img/casanueva/logo-full.webp"
    : brand.logoHorizontalUrl || brand.logo1x1Url;
  const emailClean = (brand.emailInfo || "ventas@cn.com.ar")
    .trim()
    .toLowerCase();

  return (
    <div className="min-h-dvh text-white" style={{ backgroundColor: bgPage }}>
      <header
        className="border-b border-white/10 py-4 backdrop-blur-md"
        style={{ backgroundColor: bgCard }}
      >
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            href={tenant.is_base ? "/" : "/carrito"}
            className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-white/10"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver</span>
          </Link>

          <div className="flex items-center gap-2.5">
            <img
              src={logoUrl}
              alt={tenant.fantasy_name}
              width={36}
              height={36}
              className="h-9 w-9 rounded-xl object-contain"
            />
            <span className="text-sm font-extrabold tracking-tight text-white">
              {tenant.fantasy_name}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        <div
          className="rounded-2xl border border-white/15 p-6 sm:p-8 shadow-2xl"
          style={{ backgroundColor: bgCard }}
        >
          <div
            className="inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-bold uppercase tracking-wider"
            style={{ borderColor: accent, color: accent }}
          >
            <Trash2 className="h-4 w-4" />
            <span>Baja de Cuenta</span>
          </div>

          <h1 className="mt-4 text-2xl font-extrabold text-white sm:text-3xl">
            Eliminar cuenta de {tenant.fantasy_name}
          </h1>

          <div className="mt-4 space-y-2.5 rounded-xl border border-white/10 bg-black/20 p-4 text-xs sm:text-sm text-white/80">
            <p>
              <strong>Datos que se eliminan de inmediato:</strong> acceso web/app,
              contraseña, vínculo de Google, correo electrónico, teléfono/WhatsApp,
              fecha de nacimiento y foto de perfil.
            </p>
            <p>
              <strong>Datos que se conservan por obligación legal:</strong> los
              comprobantes fiscales emitidos (facturas/tickets ARCA) se mantienen
              únicamente durante el plazo exigido por la normativa tributaria argentina.
            </p>
            <p>
              También podés solicitar asistencia escribiendo a{" "}
              <a
                href={`mailto:${emailClean}`}
                className="font-bold underline"
                style={{ color: accent }}
              >
                {emailClean}
              </a>
              .
            </p>
          </div>

          <DeleteAccountForm
            tenantSlug={tenant.slug}
            fantasyName={tenant.fantasy_name}
            accentHex={accent}
          />
        </div>
      </main>
    </div>
  );
}
