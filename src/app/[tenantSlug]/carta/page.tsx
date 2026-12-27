import PublicCartaPortal from "@/components/gastronomia/PublicCartaPortal";

export const dynamic = "force-dynamic";

export default async function TenantPublicCartaPage(context: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await context.params;
  const slug = encodeURIComponent(String(tenantSlug || "").trim().toLowerCase());
  return <PublicCartaPortal apiEndpoint={`/api/gastronomia?tenant=${slug}`} />;
}
