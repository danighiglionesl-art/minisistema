import { NextRequest, NextResponse } from "next/server";
import { extractErpSessionFromRequest } from "../erp-session";
import {
  computeMlPriceFromArticle,
  computeMlStockFromArticle,
  createMercadoLibreOAuthStart,
  disconnectTenantMercadoLibre,
  getMercadoLibrePlatformCredentials,
  getTenantMercadoLibreConfig,
  getTenantMercadoLibreLinks,
  getTenantMercadoLibreOrders,
  importAndMatchMercadoLibreItems,
  listExportableErpArticlesForMl,
  loadLiveErpArticles,
  ML_REDIRECT_URI,
  ML_WEBHOOK_URL,
  normalizeMlFixedFeeTiers,
  previewBatchForMercadoLibre,
  processMercadoLibreOrderById,
  publishBatchToMercadoLibre,
  sanitizeMlConfigForClient,
  saveTenantMercadoLibreConfig,
  saveTenantMercadoLibreLinks,
  syncLinkedItemsToMercadoLibre,
  syncRecentMercadoLibreOrders,
} from "../mercadolibre-service";
import { canSessionAccessTenantModuleAsync } from "../supabase-server";
import type { ErpTenantRecord } from "../types";

type AnyObj = Record<string, any>;

export async function handleErpMercadoLibre(
  req: NextRequest,
  tenant: ErpTenantRecord
): Promise<NextResponse> {
  const session = extractErpSessionFromRequest(req, tenant.slug);
  if (!session) {
    return NextResponse.json(
      { ok: false, message: "Sesión no iniciada." },
      { status: 401 }
    );
  }

  const allowed = await canSessionAccessTenantModuleAsync(session, tenant, [
    "carrito:mercadolibre",
    "carrito",
  ]);
  if (!allowed) {
    return NextResponse.json(
      {
        ok: false,
        message: "No tenés permisos para operar el submódulo Mercado Libre.",
      },
      { status: 403 }
    );
  }

  const actor = String(session.username || "admin");

  if (req.method === "GET") {
    const action = req.nextUrl.searchParams.get("action") || "status";

    if (action === "export_candidates") {
      const sp = req.nextUrl.searchParams;
      const out = await listExportableErpArticlesForMl(tenant, {
        q: sp.get("q") || "",
        rubroId: Number(sp.get("rubroId") || 0) || 0,
        marcaId: Number(sp.get("marcaId") || 0) || 0,
        proveedorId: Number(sp.get("proveedorId") || 0) || 0,
        minStock: sp.has("minStock") ? Number(sp.get("minStock") || 0) : 1,
        minPrice: Number(sp.get("minPrice") || 0) || 0,
        onlyUnpublished: sp.get("onlyUnpublished") !== "0",
        onlyWithGtin: sp.get("onlyWithGtin") === "1",
        onlyWithImage: sp.get("onlyWithImage") === "1",
        page: Number(sp.get("page") || 1) || 1,
        pageSize: Number(sp.get("pageSize") || 25) || 25,
      });
      return NextResponse.json(out);
    }

    if (action === "search_articles") {
      const q = String(req.nextUrl.searchParams.get("q") || "")
        .trim()
        .toUpperCase();
      const [articles, cfg] = await Promise.all([
        loadLiveErpArticles(tenant),
        getTenantMercadoLibreConfig(tenant),
      ]);
      const filtered = articles
        .filter((a) => {
          if (!a || Number(a.bl) === 1) return false;
          if (!q) return true;
          const code = String(a.c || "").toUpperCase();
          const name = String(a.n || "").toUpperCase();
          const bcs = Array.isArray(a.bc)
            ? a.bc.map((b: unknown) => String(b || "").toUpperCase()).join(" ")
            : "";
          return code.includes(q) || name.includes(q) || bcs.includes(q);
        })
        .slice(0, 30)
        .map((a) => ({
          id: Number(a.id || 0),
          c: String(a.c || ""),
          n: String(a.n || ""),
          sf: Number(a.sf ?? 0),
          p1f: Number(a.p1f ?? 0),
          p2f: Number(a.p2f ?? 0),
          mlPricePreview: computeMlPriceFromArticle(a, cfg),
          mlStockPreview: computeMlStockFromArticle(a, cfg),
        }));
      return NextResponse.json({ ok: true, items: filtered });
    }

    const [creds, cfg, links, orders, articles] = await Promise.all([
      getMercadoLibrePlatformCredentials(),
      getTenantMercadoLibreConfig(tenant),
      getTenantMercadoLibreLinks(tenant),
      getTenantMercadoLibreOrders(tenant),
      loadLiveErpArticles(tenant),
    ]);

    const artById = new Map<number, AnyObj>();
    for (const a of articles) {
      if (a?.id) artById.set(Number(a.id), a);
    }

    const enrichedLinks = links.map((l) => {
      const art = l.erpArtId ? artById.get(l.erpArtId) : null;
      return {
        ...l,
        erpStock: art ? Number(art.sf ?? 0) : null,
        erpPriceMinorista: art ? Number(art.p1f ?? 0) : null,
        erpPriceMayorista: art ? Number(art.p2f ?? 0) : null,
        erpTargetMlPrice: art ? computeMlPriceFromArticle(art, cfg) : null,
        erpTargetMlStock: art ? computeMlStockFromArticle(art, cfg) : null,
      };
    });

    return NextResponse.json({
      ok: true,
      platformConfigured: creds.configured,
      redirectUri: ML_REDIRECT_URI,
      webhookUrl: ML_WEBHOOK_URL,
      config: sanitizeMlConfigForClient(cfg),
      links: enrichedLinks,
      orders,
      summary: {
        totalLinks: enrichedLinks.length,
        matchedLinks: enrichedLinks.filter((l) => l.erpArtId > 0).length,
        unmatchedLinks: enrichedLinks.filter((l) => !l.erpArtId).length,
        totalOrders: orders.length,
        deductedOrders: orders.filter((o) => o.stockDeducted).length,
      },
    });
  }

  if (req.method === "POST") {
    const body = ((await req.json().catch(() => ({}))) || {}) as AnyObj;
    const action = String(body.action || "");

    if (action === "start_oauth") {
      const originHeader =
        req.headers.get("origin") ||
        `${req.nextUrl.protocol}//${req.nextUrl.host}`;
      const out = await createMercadoLibreOAuthStart(tenant, actor, originHeader);
      return NextResponse.json(out, { status: out.ok ? 200 : 400 });
    }

    if (action === "disconnect") {
      await disconnectTenantMercadoLibre(tenant, actor);
      return NextResponse.json({
        ok: true,
        message: "Cuenta de Mercado Libre desconectada.",
      });
    }

    if (action === "save_config") {
      const prev = await getTenantMercadoLibreConfig(tenant);
      const baseList =
        body.baseList === "mayorista" ? "mayorista" : "minorista";
      const markupPct = Math.max(
        -90,
        Math.min(500, Number(body.markupPct ?? prev.priceRule.markupPct ?? 0))
      );
      const rawStep = Number(
        body.roundingStep ?? prev.priceRule.roundingStep ?? 10
      );
      const roundingStep = [0, 1, 10, 50, 100].includes(rawStep) ? rawStep : 10;
      const extraFixedFee = Math.max(
        0,
        Math.min(
          10000000,
          Number(body.extraFixedFee ?? prev.priceRule.extraFixedFee ?? 0) || 0
        )
      );
      const freeShippingOffset = Math.max(
        0,
        Math.min(
          10000000,
          Number(
            body.freeShippingOffset ?? prev.priceRule.freeShippingOffset ?? 0
          ) || 0
        )
      );
      const useMlFixedFeeTiers =
        typeof body.useMlFixedFeeTiers === "boolean"
          ? body.useMlFixedFeeTiers
          : Boolean(prev.priceRule.useMlFixedFeeTiers);
      const mlFixedFeeTiers = normalizeMlFixedFeeTiers(
        body.mlFixedFeeTiers ?? prev.priceRule.mlFixedFeeTiers
      );

      const nextCfg = {
        ...prev,
        priceRule: {
          baseList: baseList as "minorista" | "mayorista",
          markupPct: Number.isFinite(markupPct) ? markupPct : 0,
          roundingStep,
          extraFixedFee: Math.round(extraFixedFee * 100) / 100,
          useMlFixedFeeTiers,
          mlFixedFeeTiers,
          freeShippingOffset: Math.round(freeShippingOffset * 100) / 100,
        },
        autoSyncStock: body.autoSyncStock !== false,
        autoSyncPrice: body.autoSyncPrice !== false,
        autoPauseOnZeroStock: body.autoPauseOnZeroStock !== false,
        autoDeductStockOnOrder: body.autoDeductStockOnOrder !== false,
        minStockBuffer: Math.max(
          0,
          Math.min(999, Math.floor(Number(body.minStockBuffer ?? 0)))
        ),
      };

      await saveTenantMercadoLibreConfig(tenant, nextCfg, actor, "ml_save_config");
      return NextResponse.json({
        ok: true,
        config: sanitizeMlConfigForClient(nextCfg),
        message: "Reglas de sincronización de Mercado Libre guardadas.",
      });
    }

    if (action === "import_items") {
      const out = await importAndMatchMercadoLibreItems(tenant, actor);
      return NextResponse.json(out, { status: out.ok ? 200 : 400 });
    }

    if (action === "link_item") {
      const linkId = String(body.linkId || "").trim();
      const erpArtId = Math.max(0, Math.floor(Number(body.erpArtId || 0)));
      if (!linkId) {
        return NextResponse.json(
          { ok: false, message: "Falta identificador de publicación." },
          { status: 400 }
        );
      }
      const [links, articles] = await Promise.all([
        getTenantMercadoLibreLinks(tenant),
        loadLiveErpArticles(tenant),
      ]);
      const target = links.find((l) => l.id === linkId || l.mlItemId === linkId);
      if (!target) {
        return NextResponse.json(
          { ok: false, message: "Publicación no encontrada." },
          { status: 404 }
        );
      }
      if (erpArtId === 0) {
        target.erpArtId = 0;
        target.erpCode = "";
        target.erpName = "";
        target.lastSyncStatus = "";
        target.lastSyncError = "";
      } else {
        const art = articles.find((a) => Number(a?.id) === erpArtId);
        if (!art) {
          return NextResponse.json(
            { ok: false, message: "Artículo ERP no encontrado." },
            { status: 404 }
          );
        }
        target.erpArtId = Number(art.id);
        target.erpCode = String(art.c || "");
        target.erpName = String(art.n || "");
      }
      await saveTenantMercadoLibreLinks(tenant, links, actor, "ml_manual_link");
      return NextResponse.json({
        ok: true,
        link: target,
        message:
          erpArtId > 0
            ? `Publicación vinculada a ${target.erpCode} — ${target.erpName}.`
            : "Publicación desvinculada del artículo ERP.",
      });
    }

    if (action === "sync_items") {
      const linkIds = Array.isArray(body.linkIds)
        ? body.linkIds.map((x: unknown) => String(x || "")).filter(Boolean)
        : undefined;
      const out = await syncLinkedItemsToMercadoLibre(tenant, {
        linkIds,
        actor,
        force: true,
      });
      return NextResponse.json(
        {
          ...out,
          message:
            out.message ||
            `Sincronización finalizada: ${out.synced} actualizadas, ${out.errors} con error, ${out.skipped} omitidas.`,
        },
        { status: out.ok || out.synced > 0 ? 200 : 400 }
      );
    }

    if (action === "sync_orders") {
      const out = await syncRecentMercadoLibreOrders(tenant, actor);
      return NextResponse.json(
        {
          ...out,
          message:
            out.message ||
            `Se revisaron ${out.checked} órdenes de Mercado Libre (${out.deductedCount} descontaron stock en ERP y Carrito).`,
        },
        { status: out.ok ? 200 : 400 }
      );
    }

    if (action === "deduct_order_stock") {
      const mlOrderId = String(body.mlOrderId || "").trim();
      const out = await processMercadoLibreOrderById(
        tenant,
        mlOrderId,
        actor,
        true
      );
      return NextResponse.json(
        {
          ...out,
          message:
            out.message ||
            (out.alreadyProcessed
              ? "Esta orden ya tenía el stock descontado."
              : out.deducted
                ? "Stock descontado correctamente en ERP y Carrito."
                : "No se descontó stock (revisá que los artículos estén vinculados y la orden esté pagada)."),
        },
        { status: out.ok ? 200 : 400 }
      );
    }

    if (action === "preview_publish_batch") {
      const artIds = Array.isArray(body.artIds)
        ? body.artIds.map((x: unknown) => Math.floor(Number(x || 0))).filter((n: number) => n > 0)
        : [];
      const out = await previewBatchForMercadoLibre(tenant, artIds);
      return NextResponse.json(out, { status: out.ok ? 200 : 400 });
    }

    if (action === "publish_batch") {
      const items = Array.isArray(body.items) ? body.items : [];
      const listingTypeId =
        body.listingTypeId === "gold_pro" ? "gold_pro" : "gold_special";
      const initialStatus = body.initialStatus === "paused" ? "paused" : "active";
      const warrantyText =
        body.warrantyText === "vendedor" ? "vendedor" : "sin_garantia";
      const out = await publishBatchToMercadoLibre(tenant, {
        items,
        listingTypeId,
        initialStatus,
        warrantyText,
        actor,
      });
      return NextResponse.json(out, {
        status: out.ok || out.published > 0 ? 200 : 400,
      });
    }

    return NextResponse.json(
      { ok: false, message: `Acción no reconocida: ${action}` },
      { status: 400 }
    );
  }

  return NextResponse.json({ ok: false, message: "Método no permitido." }, { status: 405 });
}
