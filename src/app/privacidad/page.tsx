import React from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { ArrowLeft, ShieldCheck, Trash2 } from "lucide-react";
import { INITIAL_SITE_CONFIG, buildWhatsAppLink } from "@/lib/site-data";
import { BrandWordmark } from "@/components/brand/BrandWordmark";
import {
  enforceOptionBranding,
  getTenantByHost,
} from "@/lib/erp/tenant-service";

export const dynamic = "force-dynamic";

async function resolvePrivacyTenant() {
  try {
    const h = await headers();
    const rawHost = h.get("x-forwarded-host") || h.get("host") || "";
    return await getTenantByHost(rawHost);
  } catch {
    return null;
  }
}

export async function generateMetadata() {
  const tenant = await resolvePrivacyTenant();
  if (tenant && !tenant.is_base) {
    return {
      title: `Política de Privacidad — ${tenant.fantasy_name}`,
      description: `Política de Privacidad y protección de datos personales de ${tenant.fantasy_name} (${tenant.business_name}).`,
    };
  }
  return {
    title: "Política de Privacidad y Protección de Datos",
    description:
      "Política de Privacidad y tratamiento de datos personales de MiniSistema conforme a la normativa vigente en la República Argentina.",
  };
}

export default async function PrivacyPolicyPage() {
  const tenant = await resolvePrivacyTenant();

  if (tenant && !tenant.is_base) {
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
    const waDigits = String(brand.whatsappDigits || "5493584198605").replace(
      /\D/g,
      ""
    );
    const waDisplay = brand.whatsappDisplay || "+54 9 3584 19-8605";
    const clubName = brand.clubName || "Club Fidel";

    return (
      <div
        className="min-h-dvh text-white"
        style={{ backgroundColor: bgPage }}
      >
        <header
          className="border-b border-white/10 py-4 backdrop-blur-md"
          style={{ backgroundColor: bgCard }}
        >
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 sm:px-6">
            <Link
              href="/carrito"
              className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-white/10"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Volver a la App</span>
            </Link>

            <div className="flex items-center gap-2.5">
              <img
                src={logoUrl}
                alt={tenant.fantasy_name}
                width={38}
                height={38}
                className="h-9 w-9 rounded-xl object-contain"
              />
              <span className="text-sm font-extrabold tracking-tight text-white">
                {tenant.fantasy_name}
              </span>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
          <div
            className="rounded-2xl border border-white/15 p-6 sm:p-10 shadow-2xl"
            style={{ backgroundColor: bgCard }}
          >
            <div
              className="inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-bold uppercase tracking-wider"
              style={{ borderColor: accent, color: accent }}
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Protección de Datos Personales</span>
            </div>

            <h1 className="mt-4 text-3xl font-extrabold text-white sm:text-4xl">
              Política de Privacidad
            </h1>
            <p className="mt-2 text-sm text-white/70">
              Responsable: <strong>{tenant.business_name}</strong> ({tenant.fantasy_name})
              {brand.cuitFmt ? ` · CUIT ${brand.cuitFmt}` : ""}
              {brand.address ? ` · ${brand.address}` : ""}
            </p>

            <div className="mt-6 space-y-6 text-sm sm:text-base leading-relaxed text-white/85">
              <section>
                <h2 className="text-lg font-extrabold" style={{ color: accent }}>
                  1. Datos que recopilamos
                </h2>
                <p className="mt-2">
                  En la aplicación oficial de <strong>{tenant.fantasy_name}</strong>{" "}
                  recopilamos únicamente los datos que el cliente ingresa voluntariamente
                  al registrarse o realizar un pedido: nombre y apellido, DNI/CUIT (para
                  facturación y programa <strong>{clubName}</strong>), correo electrónico,
                  número de WhatsApp, fecha de nacimiento, domicilio de entrega y foto de
                  perfil opcional.
                </p>
              </section>

              <section>
                <h2 className="text-lg font-extrabold" style={{ color: accent }}>
                  2. Uso de la información
                </h2>
                <p className="mt-2">
                  Los datos se utilizan exclusivamente para gestionar compras online,
                  entregas a domicilio, emisión de comprobantes fiscales, acumulación y
                  canje de puntos en <strong>{clubName}</strong>, verificación de
                  beneficios (como descuentos de cumpleaños) y soporte directo al cliente.
                  No vendemos ni cedemos datos personales a terceros con fines publicitarios.
                </p>
              </section>

              <section>
                <h2 className="text-lg font-extrabold" style={{ color: accent }}>
                  3. Permiso de cámara (Escáner de códigos)
                </h2>
                <p className="mt-2">
                  La aplicación puede solicitar acceso a la cámara del dispositivo
                  únicamente cuando el usuario utiliza las funciones{" "}
                  <strong>Soy Cajero</strong> o <strong>Consultador de Precios</strong>{" "}
                  para leer códigos de barras o códigos QR. El procesamiento se realiza en
                  tiempo real en el dispositivo y no se graban ni almacenan videos o
                  fotografías en nuestros servidores.
                </p>
              </section>

              <section>
                <h2 className="text-lg font-extrabold" style={{ color: accent }}>
                  4. Seguridad y conservación de datos
                </h2>
                <p className="mt-2">
                  Todas las comunicaciones viajan cifradas mediante HTTPS/TLS. Los
                  comprobantes fiscales emitidos se conservan según los plazos exigidos por
                  la legislación tributaria argentina (ARCA/AFIP).
                </p>
              </section>

              <section>
                <h2 className="text-lg font-extrabold" style={{ color: accent }}>
                  5. Acceso, rectificación y eliminación de cuenta (Ley 25.326)
                </h2>
                <p className="mt-2">
                  Conforme a la Ley N° 25.326 de Protección de los Datos Personales, podés
                  actualizar tus datos desde <strong>Mi Perfil</strong> o solicitar la
                  eliminación definitiva de tu cuenta y datos personales directamente desde
                  la aplicación o en nuestra página de baja de cuenta.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Link
                    href="/eliminar-cuenta"
                    className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-extrabold text-black transition-opacity hover:opacity-90"
                    style={{ backgroundColor: accent }}
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Eliminar mi cuenta y datos</span>
                  </Link>
                  <a
                    href={`mailto:${emailClean}`}
                    className="inline-flex items-center rounded-xl border border-white/20 bg-white/5 px-4 py-2.5 text-sm font-bold text-white hover:bg-white/10"
                  >
                    {emailClean}
                  </a>
                  <a
                    href={`https://wa.me/${waDigits}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center rounded-xl border border-white/20 bg-white/5 px-4 py-2.5 text-sm font-bold text-white hover:bg-white/10"
                  >
                    WhatsApp {waDisplay}
                  </a>
                </div>
              </section>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="ms-tapiz-bg min-h-dvh text-[var(--color-blanco)]">
      <header className="border-b border-[var(--color-blanco)]/10 bg-[var(--color-petroleo)]/95 py-5 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 sm:px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--color-blanco)]/20 bg-[var(--color-blanco)]/5 px-4 py-2 text-xs font-bold text-[var(--color-blanco)] transition-colors hover:border-[var(--color-menta)] hover:text-[var(--color-menta)]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver al inicio</span>
          </Link>

          <img
            src="/brand/header-isologotipo.png"
            alt="minisistema. SISTEMAS A MEDIDA"
            width={180}
            height={42}
            className="h-8 w-auto object-contain"
          />
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
        <div className="ms-card-surface rounded-3xl border border-[var(--color-blanco)]/15 bg-[var(--color-petroleo)] p-6 sm:p-10">
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--color-menta)] bg-[var(--color-blanco)]/5 px-3.5 py-1 text-xs font-bold uppercase tracking-wider text-[var(--color-menta)]">
            <ShieldCheck className="h-4 w-4" />
            <span>Protección de Datos Personales</span>
          </div>

          <h1 className="mt-4 text-3xl font-extrabold text-[var(--color-blanco)] sm:text-4xl">
            Política de Privacidad
          </h1>

          <div className="mt-6 space-y-6 text-sm sm:text-base leading-relaxed text-[var(--color-blanco)]/85">
            <section>
              <h2 className="text-lg font-extrabold text-[var(--color-menta)]">
                1. Finalidad de los datos recolectados
              </h2>
              <p className="mt-2">
                En <BrandWordmark className="mx-0.5" /> <strong>— Sistemas a Medida</strong>{" "}
                recolectamos únicamente la información comercial y de contacto que el usuario
                proporciona voluntariamente a través del Configurador de Proyectos o del formulario
                de contacto (nombre y apellido, comercio o institución, localidad, provincia, número
                de WhatsApp, correo electrónico y descripción de su necesidad) con el único fin de
                analizar su consulta y elaborar una propuesta comercial personalizada.
              </p>
            </section>

            <section>
              <h2 className="text-lg font-extrabold text-[var(--color-menta)]">
                2. Minimización y confidencialidad
              </h2>
              <p className="mt-2">
                No solicitamos información financiera sensible, claves ni credenciales de otros
                sistemas en nuestros formularios públicos. Los datos recibidos son tratados de forma
                confidencial y no se comercializan ni ceden a terceros ajenos a la atención
                comercial de <BrandWordmark className="mx-0.5" />
              </p>
            </section>

            <section>
              <h2 className="text-lg font-extrabold text-[var(--color-menta)]">
                3. Derechos de acceso, rectificación y supresión (Ley 25.326)
              </h2>
              <p className="mt-2">
                En cumplimiento de la normativa aplicable en la República Argentina en materia de
                Protección de los Datos Personales (Ley N° 25.326), el titular de los datos podrá en
                cualquier momento solicitar el acceso, actualización, rectificación o eliminación de
                sus datos comunicándose a través de nuestro canal oficial de WhatsApp comercial (
                <a
                  href={buildWhatsAppLink()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-[var(--color-menta)] underline"
                >
                  {INITIAL_SITE_CONFIG.whatsappDisplay}
                </a>
                ).
              </p>
            </section>

            <section>
              <h2 className="text-lg font-extrabold text-[var(--color-menta)]">
                4. Seguridad de las comunicaciones
              </h2>
              <p className="mt-2">
                Todas las comunicaciones del sitio se realizan mediante conexiones cifradas HTTPS y
                controles de acceso restringidos para la administración interna de consultas.
              </p>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
