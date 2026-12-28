"use client";

import { useEffect, useMemo, useState } from "react";

interface PublicCartaProps {
  apiEndpoint: string;
}

interface CartaCat {
  id: string;
  nombre: string;
  orden: number;
}

interface CartaModOpt {
  id: string;
  nombre: string;
  precioExtra: number;
}

interface CartaMod {
  id: string;
  nombre: string;
  opciones: CartaModOpt[];
}

interface CartaItem {
  id: string;
  codigo: string;
  nombre: string;
  descripcion: string;
  categoriaId: string;
  esCombo: boolean;
  comboDetalle: string;
  precioLista: number;
  precio: number;
  modificadorIds: string[];
}

interface CartaPayload {
  tenant: {
    slug: string;
    fantasyName: string;
    logoUrl: string;
    primaryColor: string;
    accentColor: string;
  };
  config: {
    nombreLocal: string;
    rubro: string;
    activarCartaQr: boolean;
    permitirPedidoWhatsapp: boolean;
    whatsapp: string;
    direccion: string;
    horario: string;
  };
  categorias: CartaCat[];
  items: CartaItem[];
  modificadores: CartaMod[];
}

const fmtArs = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 0,
});

export default function PublicCartaPortal({ apiEndpoint }: PublicCartaProps) {
  const [data, setData] = useState<CartaPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [catFilter, setCatFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({});

  useEffect(() => {
    let active = true;
    fetch(apiEndpoint, { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        if (json && json.ok) {
          setData(json as CartaPayload);
        } else {
          setError(json?.message || "No se pudo cargar la carta.");
        }
      })
      .catch(() => {
        if (active) setError("No se pudo conectar con la carta digital.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiEndpoint]);

  const primary = data?.tenant.primaryColor || "#112D3A";
  const accent = data?.tenant.accentColor || "#56D7A1";

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.items.filter((it) => {
      if (catFilter !== "ALL" && it.categoriaId !== catFilter) return false;
      if (q) {
        return (
          it.nombre.toLowerCase().includes(q) ||
          it.descripcion.toLowerCase().includes(q) ||
          it.comboDetalle.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, catFilter, query]);

  const cartList = useMemo(() => {
    if (!data) return [];
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const item = data.items.find((i) => i.id === id);
        return item ? { item, qty } : null;
      })
      .filter(Boolean) as Array<{ item: CartaItem; qty: number }>;
  }, [data, cart]);

  const cartTotal = useMemo(
    () => cartList.reduce((acc, row) => acc + row.item.precio * row.qty, 0),
    [cartList]
  );

  function bumpCart(id: string, delta: number) {
    setCart((prev) => {
      const nextQty = Math.max(0, (prev[id] || 0) + delta);
      const copy = { ...prev };
      if (nextQty === 0) delete copy[id];
      else copy[id] = nextQty;
      return copy;
    });
  }

  function buildWhatsappUrl() {
    if (!data || !data.config.whatsapp || cartList.length === 0) return "";
    const lines = [
      `Hola! Quiero consultar/pedir de *${data.config.nombreLocal}*:`,
      ...cartList.map(
        (r) => `• ${r.qty}x ${r.item.nombre} (${fmtArs.format(r.item.precio * r.qty)})`
      ),
      `*Total estimado:* ${fmtArs.format(cartTotal)}`,
    ];
    return `https://wa.me/${data.config.whatsapp}?text=${encodeURIComponent(lines.join("\n"))}`;
  }

  if (loading) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f8fafc", color: "#112D3A", fontFamily: "system-ui, sans-serif" }}>
        <strong>Cargando carta...</strong>
      </main>
    );
  }

  if (error || !data) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f8fafc", color: "#991b1b", fontFamily: "system-ui, sans-serif", padding: 24 }}>
        <strong>{error || "Carta no disponible."}</strong>
      </main>
    );
  }

  if (!data.config.activarCartaQr) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#f8fafc", color: "#112D3A", fontFamily: "system-ui, sans-serif", padding: 24 }}>
        <strong>La carta digital de {data.config.nombreLocal} está pausada temporalmente.</strong>
      </main>
    );
  }

  const modsById = new Map(data.modificadores.map((m) => [m.id, m]));

  return (
    <div style={{ minHeight: "100vh", background: "#f8fafc", color: "#0f172a", fontFamily: "system-ui, -apple-system, sans-serif", paddingBottom: cartList.length > 0 ? 96 : 32 }}>
      <header style={{ background: primary, color: "#ffffff", padding: "22px 16px", borderBottom: `4px solid ${accent}` }}>
        <div style={{ maxWidth: 860, margin: "0 auto", display: "flex", alignItems: "center", gap: 14 }}>
          {data.tenant.logoUrl ? (
            <img
              src={data.tenant.logoUrl}
              alt={data.config.nombreLocal}
              style={{ width: 52, height: 52, borderRadius: 12, objectFit: "cover", background: "#fff" }}
            />
          ) : null}
          <div>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>{data.config.nombreLocal}</h1>
            <div style={{ fontSize: 13, opacity: 0.88, marginTop: 2 }}>
              {[data.config.rubro, data.config.horario, data.config.direccion].filter(Boolean).join(" · ")}
            </div>
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 860, margin: "0 auto", padding: "16px" }}>
        <div style={{ display: "grid", gap: 10, marginBottom: 16 }}>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar café, combo, licuado..."
            style={{
              width: "100%",
              height: 42,
              padding: "0 14px",
              borderRadius: 12,
              border: "1px solid #cbd5e1",
              background: "#ffffff",
              fontSize: 14,
              boxSizing: "border-box",
            }}
          />
          <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 4 }}>
            <button
              type="button"
              onClick={() => setCatFilter("ALL")}
              style={{
                height: 36,
                padding: "0 14px",
                borderRadius: 10,
                border: "1px solid #cbd5e1",
                background: catFilter === "ALL" ? primary : "#ffffff",
                color: catFilter === "ALL" ? accent : "#112D3A",
                fontWeight: 700,
                fontSize: 13,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Todos
            </button>
            {data.categorias.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCatFilter(c.id)}
                style={{
                  height: 36,
                  padding: "0 14px",
                  borderRadius: 10,
                  border: "1px solid #cbd5e1",
                  background: catFilter === c.id ? primary : "#ffffff",
                  color: catFilter === c.id ? accent : "#112D3A",
                  fontWeight: 700,
                  fontSize: 13,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {c.nombre}
              </button>
            ))}
          </div>
        </div>

        {filteredItems.length === 0 ? (
          <div style={{ background: "#fff", borderRadius: 14, padding: 28, textAlign: "center", color: "#64748b", border: "1px solid #e2e8f0" }}>
            No hay productos publicados con ese filtro.
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gridAutoRows: "1fr", alignItems: "stretch", gap: 12 }}>
            {filteredItems.map((it) => {
              const qty = cart[it.id] || 0;
              const ahorro = it.esCombo && it.precioLista > it.precio ? it.precioLista - it.precio : 0;
              const itemMods = (it.modificadorIds || [])
                .map((mid) => modsById.get(mid))
                .filter(Boolean) as CartaMod[];

              return (
                <article
                  key={it.id}
                  style={{
                    background: "#ffffff",
                    border: it.esCombo ? `2px solid ${accent}` : "1px solid #e2e8f0",
                    borderRadius: 14,
                    padding: 14,
                    height: "100%",
                    boxSizing: "border-box",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 15, color: "#112D3A" }}>
                      {it.esCombo ? "★ " : ""}
                      {it.nombre}
                    </div>
                    {it.comboDetalle ? (
                      <div style={{ fontSize: 12.5, fontWeight: 700, color: "#b45309", marginTop: 3 }}>
                        {it.comboDetalle}
                      </div>
                    ) : null}
                    {it.descripcion ? (
                      <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "#475569", lineHeight: 1.4 }}>
                        {it.descripcion}
                      </p>
                    ) : null}
                    {itemMods.length > 0 ? (
                      <div style={{ marginTop: 6, fontSize: 11.5, color: "#0f766e", fontWeight: 600 }}>
                        Opciones: {itemMods.map((m) => m.nombre).join(" · ")}
                      </div>
                    ) : null}
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 17, color: "#112D3A" }}>{fmtArs.format(it.precio)}</strong>
                      {ahorro > 0 ? (
                        <div style={{ fontSize: 11, color: "#0f766e", fontWeight: 700 }}>
                          Ahorrás {fmtArs.format(ahorro)}
                        </div>
                      ) : null}
                    </div>
                    {data.config.permitirPedidoWhatsapp && data.config.whatsapp ? (
                      qty > 0 ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => bumpCart(it.id, -1)}
                            style={{ width: 32, height: 32, borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", fontWeight: 800, cursor: "pointer" }}
                          >
                            −
                          </button>
                          <strong style={{ minWidth: 20, textAlign: "center" }}>{qty}</strong>
                          <button
                            type="button"
                            onClick={() => bumpCart(it.id, 1)}
                            style={{ width: 32, height: 32, borderRadius: 8, border: "none", background: primary, color: accent, fontWeight: 800, cursor: "pointer" }}
                          >
                            +
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => bumpCart(it.id, 1)}
                          style={{ height: 34, padding: "0 12px", borderRadius: 9, border: "none", background: primary, color: accent, fontWeight: 700, fontSize: 12.5, cursor: "pointer" }}
                        >
                          + Sumar
                        </button>
                      )
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {cartList.length > 0 && data.config.permitirPedidoWhatsapp && data.config.whatsapp ? (
        <div
          style={{
            position: "fixed",
            left: 12,
            right: 12,
            bottom: 12,
            maxWidth: 836,
            margin: "0 auto",
            background: primary,
            color: "#ffffff",
            borderRadius: 14,
            padding: "12px 16px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            boxShadow: "0 14px 36px rgba(0,0,0,0.28)",
          }}
        >
          <div>
            <div style={{ fontSize: 12, opacity: 0.85 }}>{cartList.reduce((a, r) => a + r.qty, 0)} ítems seleccionados</div>
            <strong style={{ fontSize: 18 }}>{fmtArs.format(cartTotal)}</strong>
          </div>
          <a
            href={buildWhatsappUrl()}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              height: 40,
              padding: "0 16px",
              borderRadius: 10,
              background: accent,
              color: "#112D3A",
              fontWeight: 800,
              fontSize: 13.5,
              display: "inline-flex",
              alignItems: "center",
              textDecoration: "none",
            }}
          >
            📲 Pedir por WhatsApp
          </a>
        </div>
      ) : null}
    </div>
  );
}
