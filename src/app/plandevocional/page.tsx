import type { Metadata, Viewport } from "next";
import { PlanDevocionalClient } from "@/components/plandevocional/PlanDevocionalClient";

export const viewport: Viewport = {
  themeColor: "#3F3B2E",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: {
    absolute: "Plan Devocional • Centro Cristiano Nueva Vida",
  },
  description:
    "Plan Devocional de lectura bíblica continua de 365 días. Centro Cristiano Nueva Vida.",
  manifest: "/plandevocional/manifest.webmanifest",
  icons: {
    icon: "/plandevocional/icon-192.png",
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
