import type { Metadata, Viewport } from "next";
import { PlanDevocionalClient } from "@/components/plandevocional/PlanDevocionalClient";

export const viewport: Viewport = {
  themeColor: "#112D3A",
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: {
    absolute: "Plan Devocional 2027 • Centro Cristiano Nueva Vida",
  },
  description:
    "Plan Devocional 2027 de Centro Cristiano Nueva Vida. Una aventura de 365 días a través de la Palabra de Dios.",
  manifest: "/plandevocional/manifest.webmanifest",
  icons: {
    icon: "/sistema/assets/img/minisistema/icon-192.png?v=4",
    apple: "/sistema/assets/img/minisistema/icon-192.png?v=4",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Devocional 2027",
  },
  alternates: {
    canonical: "https://www.minisistema.com.ar/plandevocional",
  },
};

export default function PlanDevocionalPage() {
  return <PlanDevocionalClient />;
}
