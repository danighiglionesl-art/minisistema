import type { Metadata, Viewport } from "next";
import { PlanDevocionalClient } from "@/components/plandevocional/PlanDevocionalClient";

export const viewport: Viewport = {
  themeColor: "#3F3B2E",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  metadataBase: new URL("https://www.plandevocional.com.ar"),
  title: {
    absolute: "Plan Devocional • Centro Cristiano Nueva Vida",
  },
  description:
    "Plan Devocional de lectura bíblica continua de 365 días. Centro Cristiano Nueva Vida.",
  keywords: [
    "Plan Devocional",
    "Centro Cristiano Nueva Vida",
    "Lectura bíblica",
    "Plan de lectura 365 días",
  ],
  alternates: {
    canonical: "https://www.plandevocional.com.ar",
  },
  openGraph: {
    type: "website",
    locale: "es_AR",
    url: "https://www.plandevocional.com.ar",
    siteName: "Plan Devocional • Centro Cristiano Nueva Vida",
    title: "Plan Devocional • Centro Cristiano Nueva Vida",
    description:
      "Plan Devocional de lectura bíblica continua de 365 días. Seguí tu lectura diaria y perseveremos juntos en la Palabra.",
    images: [
      {
        url: "https://www.plandevocional.com.ar/plandevocional/icon-512.png",
        width: 512,
        height: 512,
        alt: "Plan Devocional • Centro Cristiano Nueva Vida",
      },
    ],
  },
  twitter: {
    card: "summary",
    title: "Plan Devocional • Centro Cristiano Nueva Vida",
    description:
      "Plan Devocional de lectura bíblica continua de 365 días. Seguí tu lectura diaria y perseveremos juntos en la Palabra.",
    images: ["https://www.plandevocional.com.ar/plandevocional/icon-512.png"],
  },
  manifest: "/plandevocional/manifest.webmanifest",
  icons: {
    icon: "/plandevocional/icon-192.png",
    shortcut: "/plandevocional/icon-192.png",
    apple: "/plandevocional/icon-192.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Plan Devocional",
  },
};

export default function PlanDevocionalPage() {
  return <PlanDevocionalClient />;
}
