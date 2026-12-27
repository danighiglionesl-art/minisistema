import PublicCartaPortal from "@/components/gastronomia/PublicCartaPortal";

export const dynamic = "force-dynamic";

export default function PublicCartaPage() {
  return <PublicCartaPortal apiEndpoint="/api/gastronomia" />;
}
