"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  Loader2,
  Search,
} from "lucide-react";

export interface GeoCatalogs {
  paises: string[];
  provincias: string[];
  localidadesPorProvincia: Record<string, Array<{ nombre: string; cp?: string }>>;
}

interface ClientRegistrationFormProps {
  catalogs: GeoCatalogs;
}

type ActiveTab = "generales" | "impositivos";

interface SubmittedSummary {
  codigo: number;
  nombre: string;
  razonSocial: string;
  nroDoc: string;
  respIva: string;
  email: string;
  localidad: string;
  provincia: string;
  isNew: boolean;
}

const COUNTRY_CODES = [
  { value: "+549", label: "AR +54 9" },
  { value: "+55", label: "BR +55" },
  { value: "+56", label: "CL +56" },
  { value: "+595", label: "PY +595" },
  { value: "+598", label: "UY +598" },
  { value: "+591", label: "BO +591" },
  { value: "+1", label: "US +1" },
  { value: "+34", label: "ES +34" },
];

const RESP_IVA_OPTIONS = [
  "CONSUMIDOR FINAL",
  "MONOTRIBUTO",
  "IVA RESPONSABLE INSCRIPTO",
  "IVA SUJETO EXENTO",
];

const TIPO_DOC_OPTIONS = ["CUIT", "DNI", "CUIL"];

const REGIMEN_IIBB_OPTIONS = [
  "NO INSCRIPTO",
  "LOCAL",
  "CONVENIO MULTILATERAL",
  "EXENTO",
];

function cleanDigits(raw: string): string {
  return raw.replace(/\D+/g, "");
}

function formatCuit(raw: string): string {
  const d = cleanDigits(raw);
  if (d.length === 11) {
    return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`;
  }
  return raw.trim().toUpperCase();
}

function validateCuitModulo11(raw: string): boolean {
  const d = cleanDigits(raw);
  if (d.length !== 11) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(d[i]) * weights[i];
  }
  let mod = 11 - (sum % 11);
  if (mod === 11) mod = 0;
  if (mod === 10) mod = 9;
  return mod === Number(d[10]);
}

function normalizeRespIva(raw: string): string {
  const up = raw.trim().toUpperCase();
  if (up.includes("INSCRIPTO")) return "IVA RESPONSABLE INSCRIPTO";
  if (up.includes("MONOTRIBUTO")) return "MONOTRIBUTO";
  if (up.includes("EXENTO")) return "IVA SUJETO EXENTO";
  return "CONSUMIDOR FINAL";
}

function splitFullName(fullName: string): { nombrePila: string; apellido: string } {
  const clean = fullName.trim().toUpperCase();
  if (!clean) return { nombrePila: "", apellido: "" };
  if (clean.includes(",")) {
    const [ap, ...rest] = clean.split(",");
    return {
      apellido: ap.trim(),
      nombrePila: rest.join(" ").trim(),
    };
  }
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return { nombrePila: parts[0], apellido: "" };
  return {
    apellido: parts[0],
    nombrePila: parts.slice(1).join(" "),
  };
}

function splitPhone(rawPhone: string): { code: string; local: string } {
  const clean = rawPhone.trim();
  if (!clean) return { code: "+549", local: "" };
  for (const c of COUNTRY_CODES) {
    if (clean.startsWith(c.value)) {
      return {
        code: c.value,
        local: clean.slice(c.value.length).trim(),
      };
    }
  }
  return { code: "+549", local: clean };
}

const INPUT_CLASS =
  "h-11 w-full rounded-xl border border-[var(--color-blanco)]/25 bg-[var(--color-tapiz,#1C4456)] px-3.5 text-sm text-[var(--color-blanco)] placeholder:text-[var(--color-blanco)]/50 [color-scheme:dark] transition-colors focus:border-[var(--color-menta)] focus:outline-none";

const SELECT_CLASS =
  "h-11 w-full rounded-xl border border-[var(--color-blanco)]/25 bg-[var(--color-tapiz,#1C4456)] px-3 text-sm text-[var(--color-blanco)] [color-scheme:dark] transition-colors focus:border-[var(--color-menta)] focus:outline-none";

const LABEL_CLASS =
  "mb-1.5 block text-xs font-bold uppercase tracking-wider text-[var(--color-blanco)]/90";

export function ClientRegistrationForm({ catalogs }: ClientRegistrationFormProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab>("generales");

  // Identificadores si se encontró registro previo en ERP
  const [existingId, setExistingId] = useState<number>(0);
  const [matchBanner, setMatchBanner] = useState<{
    kind: "erp" | "arca";
    title: string;
    detail: string;
  } | null>(null);

  // Solapa 1: Datos Generales
  const [quickDoc, setQuickDoc] = useState("");
  const [nombrePila, setNombrePila] = useState("");
  const [apellido, setApellido] = useState("");
  const [calle, setCalle] = useState("");
  const [numero, setNumero] = useState("");
  const [piso, setPiso] = useState("");
  const [depto, setDepto] = useState("");
  const [torre, setTorre] = useState("");
  const [barrio, setBarrio] = useState("");
  const [pais, setPais] = useState("ARGENTINA");
  const [provincia, setProvincia] = useState("CÓRDOBA");
  const [localidad, setLocalidad] = useState("RÍO CUARTO");
  const [customLocalidad, setCustomLocalidad] = useState(false);
  const [cp, setCp] = useState("5800");
  const [celularCodPais, setCelularCodPais] = useState("+549");
  const [celular, setCelular] = useState("");
  const [fechaNacimiento, setFechaNacimiento] = useState("");
  const [email, setEmail] = useState("");

  // Solapa 2: Datos Impositivos
  const [razonSocial, setRazonSocial] = useState("");
  const [calleFiscal, setCalleFiscal] = useState("");
  const [numeroFiscal, setNumeroFiscal] = useState("");
  const [pisoFiscal, setPisoFiscal] = useState("");
  const [deptoFiscal, setDeptoFiscal] = useState("");
  const [torreFiscal, setTorreFiscal] = useState("");
  const [barrioFiscal, setBarrioFiscal] = useState("");
  const [paisFiscal, setPaisFiscal] = useState("ARGENTINA");
  const [provinciaFiscal, setProvinciaFiscal] = useState("CÓRDOBA");
  const [localidadFiscal, setLocalidadFiscal] = useState("RÍO CUARTO");
  const [customLocalidadFiscal, setCustomLocalidadFiscal] = useState(false);
  const [cpFiscal, setCpFiscal] = useState("5800");
  const [respIva, setRespIva] = useState("CONSUMIDOR FINAL");
  const [tipoDoc, setTipoDoc] = useState("CUIT");
  const [nroDoc, setNroDoc] = useState("");
  const [regimenIibb, setRegimenIibb] = useState("NO INSCRIPTO");
  const [nroIibb, setNroIibb] = useState("");

  // Control y estado
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<SubmittedSummary | null>(null);

  const localidadesPersonal = useMemo(() => {
    return catalogs.localidadesPorProvincia[provincia] || [];
  }, [catalogs.localidadesPorProvincia, provincia]);

  const localidadesFiscal = useMemo(() => {
    return catalogs.localidadesPorProvincia[provinciaFiscal] || [];
  }, [catalogs.localidadesPorProvincia, provinciaFiscal]);

  const handleProvinciaChange = (nextProv: string) => {
    setProvincia(nextProv);
    const list = catalogs.localidadesPorProvincia[nextProv] || [];
    if (list.length > 0) {
      setCustomLocalidad(false);
      setLocalidad(list[0].nombre);
      if (list[0].cp) setCp(list[0].cp);
    } else {
      setCustomLocalidad(true);
      setLocalidad("");
    }
  };

  const handleLocalidadSelect = (val: string) => {
    if (val === "__OTHER__") {
      setCustomLocalidad(true);
      setLocalidad("");
      return;
    }
    setCustomLocalidad(false);
    setLocalidad(val);
    const match = localidadesPersonal.find((l) => l.nombre === val);
    if (match?.cp) setCp(match.cp);
  };

  const handleProvinciaFiscalChange = (nextProv: string) => {
    setProvinciaFiscal(nextProv);
    const list = catalogs.localidadesPorProvincia[nextProv] || [];
    if (list.length > 0) {
      setCustomLocalidadFiscal(false);
      setLocalidadFiscal(list[0].nombre);
      if (list[0].cp) setCpFiscal(list[0].cp);
    } else {
      setCustomLocalidadFiscal(true);
      setLocalidadFiscal("");
    }
  };

  const handleLocalidadFiscalSelect = (val: string) => {
    if (val === "__OTHER__") {
      setCustomLocalidadFiscal(true);
      setLocalidadFiscal("");
      return;
    }
    setCustomLocalidadFiscal(false);
    setLocalidadFiscal(val);
    const match = localidadesFiscal.find((l) => l.nombre === val);
    if (match?.cp) setCpFiscal(match.cp);
  };

  const copyPersonalToFiscal = (onlyIfEmpty = false) => {
    const fullNombre = [apellido.trim(), nombrePila.trim()].filter(Boolean).join(", ");
    if (!onlyIfEmpty || !razonSocial.trim()) {
      if (fullNombre) setRazonSocial(fullNombre.toUpperCase());
    }
    if (!onlyIfEmpty || !calleFiscal.trim()) setCalleFiscal(calle);
    if (!onlyIfEmpty || !numeroFiscal.trim()) setNumeroFiscal(numero);
    if (!onlyIfEmpty || !pisoFiscal.trim()) setPisoFiscal(piso);
    if (!onlyIfEmpty || !deptoFiscal.trim()) setDeptoFiscal(depto);
    if (!onlyIfEmpty || !torreFiscal.trim()) setTorreFiscal(torre);
    if (!onlyIfEmpty || !barrioFiscal.trim()) setBarrioFiscal(barrio);
    if (!onlyIfEmpty || !paisFiscal.trim()) setPaisFiscal(pais);
    if (!onlyIfEmpty || !provinciaFiscal.trim()) setProvinciaFiscal(provincia);
    if (!onlyIfEmpty || !localidadFiscal.trim()) {
      setLocalidadFiscal(localidad);
      setCustomLocalidadFiscal(customLocalidad);
    }
    if (!onlyIfEmpty || !cpFiscal.trim()) setCpFiscal(cp);
    if ((!onlyIfEmpty || !nroDoc.trim()) && quickDoc.trim()) {
      const digits = cleanDigits(quickDoc);
      setTipoDoc(digits.length === 11 ? "CUIT" : "DNI");
      setNroDoc(digits.length === 11 ? formatCuit(digits) : quickDoc.trim().toUpperCase());
    }
  };

  const applyLocalitySafe = (
    targetProv: string,
    targetLoc: string,
    targetCp: string,
    isFiscal: boolean
  ) => {
    const provUp = targetProv.trim().toUpperCase();
    const locUp = targetLoc.trim().toUpperCase();
    const cpClean = targetCp.trim().toUpperCase();

    if (provUp && catalogs.provincias.includes(provUp)) {
      if (isFiscal) setProvinciaFiscal(provUp);
      else setProvincia(provUp);
    }
    const list = catalogs.localidadesPorProvincia[provUp] || [];
    if (locUp) {
      const hit = list.find((l) => l.nombre === locUp);
      if (isFiscal) {
        setCustomLocalidadFiscal(!hit);
        setLocalidadFiscal(locUp);
        if (cpClean || hit?.cp) setCpFiscal(cpClean || hit?.cp || "");
      } else {
        setCustomLocalidad(!hit);
        setLocalidad(locUp);
        if (cpClean || hit?.cp) setCp(cpClean || hit?.cp || "");
      }
    } else if (cpClean) {
      if (isFiscal) setCpFiscal(cpClean);
      else setCp(cpClean);
    }
  };

  const handleLookupDoc = async (rawInput: string) => {
    const digits = cleanDigits(rawInput);
    setErrorMsg(null);
    setInfoMsg(null);

    if (digits.length < 7) {
      setErrorMsg("Ingresá un DNI (7-8 dígitos) o CUIT (11 dígitos) para consultar.");
      return;
    }
    if (digits.length === 11 && !validateCuitModulo11(digits)) {
      setErrorMsg("El CUIT ingresado no supera la verificación de dígito verificador.");
      return;
    }

    const formatted = digits.length === 11 ? formatCuit(digits) : digits;
    setQuickDoc(formatted);
    setNroDoc(formatted);
    setTipoDoc(digits.length === 11 ? "CUIT" : "DNI");

    setLookupLoading(true);
    try {
      const res = await fetch(
        `/api/registro-cliente?doc=${encodeURIComponent(digits)}`
      );
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.message || "No se pudo consultar el documento.");
        return;
      }

      if (data.foundInErp && data.client) {
        const c = data.client;
        setExistingId(Number(c.id || 0));
        const split =
          c.nombrePila || c.apellido
            ? {
                nombrePila: String(c.nombrePila || "").toUpperCase(),
                apellido: String(c.apellido || "").toUpperCase(),
              }
            : splitFullName(String(c.nombre || ""));
        setNombrePila(split.nombrePila);
        setApellido(split.apellido);
        if (c.calle) setCalle(String(c.calle).toUpperCase());
        if (c.numero) setNumero(String(c.numero).toUpperCase());
        setPiso(String(c.piso || "").toUpperCase());
        setDepto(String(c.depto || "").toUpperCase());
        setTorre(String(c.torre || "").toUpperCase());
        setBarrio(String(c.barrio || "").toUpperCase());
        if (c.pais) setPais(String(c.pais).toUpperCase());
        applyLocalitySafe(
          String(c.provincia || "CÓRDOBA"),
          String(c.localidad || ""),
          String(c.cp || ""),
          false
        );

        const phoneSplit = splitPhone(String(c.celular || c.telefono || ""));
        setCelularCodPais(phoneSplit.code);
        setCelular(phoneSplit.local);
        if (c.fechaNacimiento) setFechaNacimiento(String(c.fechaNacimiento));
        if (c.email) setEmail(String(c.email).trim().toLowerCase());

        setRazonSocial(String(c.razonSocial || c.nombre || "").toUpperCase());
        setCalleFiscal(String(c.calleFiscal || c.calle || "").toUpperCase());
        setNumeroFiscal(String(c.numeroFiscal || c.numero || "").toUpperCase());
        setPisoFiscal(String(c.pisoFiscal || c.piso || "").toUpperCase());
        setDeptoFiscal(String(c.deptoFiscal || c.depto || "").toUpperCase());
        setTorreFiscal(String(c.torreFiscal || c.torre || "").toUpperCase());
        setBarrioFiscal(String(c.barrioFiscal || c.barrio || "").toUpperCase());
        if (c.paisFiscal) setPaisFiscal(String(c.paisFiscal).toUpperCase());
        applyLocalitySafe(
          String(c.provinciaFiscal || c.provincia || "CÓRDOBA"),
          String(c.localidadFiscal || c.localidad || ""),
          String(c.cpFiscal || c.cp || ""),
          true
        );
        setRespIva(normalizeRespIva(String(c.respIva || "CONSUMIDOR FINAL")));
        if (c.tipoDoc) setTipoDoc(String(c.tipoDoc).toUpperCase());
        if (c.nroDoc) {
          const docFmt = formatCuit(String(c.nroDoc));
          setNroDoc(docFmt);
          setQuickDoc(docFmt);
        }
        if (c.regimenIibb) setRegimenIibb(String(c.regimenIibb).toUpperCase());
        if (c.nroIibb) setNroIibb(String(c.nroIibb).toUpperCase());

        setMatchBanner({
          kind: "erp",
          title: "Ficha existente encontrada en MiniSistema",
          detail: "Revisá o actualizá tus datos y confirmá para mantener tu registro al día.",
        });
        return;
      }

      if (data.foundInArca && data.taxpayer) {
        const t = data.taxpayer;
        setExistingId(0);
        const arcaCuit = formatCuit(String(t.cuit || digits));
        setQuickDoc(arcaCuit);
        setNroDoc(arcaCuit);
        setTipoDoc(cleanDigits(arcaCuit).length === 11 ? "CUIT" : "DNI");

        const rs = String(t.razonSocial || "").toUpperCase();
        setRazonSocial(rs);
        if (!nombrePila && !apellido) {
          const sp = splitFullName(rs);
          setApellido(sp.apellido);
          setNombrePila(sp.nombrePila);
        }
        setRespIva(normalizeRespIva(String(t.respIva || "CONSUMIDOR FINAL")));
        if (t.calle) {
          const cUp = String(t.calle).toUpperCase();
          setCalleFiscal(cUp);
          if (!calle) setCalle(cUp);
        }
        if (t.numero) {
          const nUp = String(t.numero).toUpperCase();
          setNumeroFiscal(nUp);
          if (!numero) setNumero(nUp);
        }
        if (t.piso) {
          const pUp = String(t.piso).toUpperCase();
          setPisoFiscal(pUp);
          if (!piso) setPiso(pUp);
        }
        if (t.dpto) {
          const dUp = String(t.dpto).toUpperCase();
          setDeptoFiscal(dUp);
          if (!depto) setDepto(dUp);
        }
        if (t.provincia || t.localidad || t.cp) {
          applyLocalitySafe(
            String(t.provincia || provinciaFiscal),
            String(t.localidad || ""),
            String(t.cp || ""),
            true
          );
          if (!calle) {
            applyLocalitySafe(
              String(t.provincia || provincia),
              String(t.localidad || ""),
              String(t.cp || ""),
              false
            );
          }
        }
        if (t.nroIibb) setNroIibb(String(t.nroIibb).toUpperCase());

        setMatchBanner({
          kind: "arca",
          title: `Datos fiscales recuperados (${data.sourceLabel || "Padrón ARCA"})`,
          detail: "Completá tus datos de contacto y verificá la ficha antes de guardar.",
        });
        return;
      }

      setExistingId(0);
      setMatchBanner(null);
      setInfoMsg(
        data.message || "Sin datos previos en padrón. Completá los campos manualmente."
      );
    } catch {
      setErrorMsg("Error de conexión al consultar el padrón. Podés cargar tus datos manualmente.");
    } finally {
      setLookupLoading(false);
    }
  };

  const handleGoToImpositivos = () => {
    setErrorMsg(null);
    copyPersonalToFiscal(true);
    setActiveTab("impositivos");
  };

  const handleReset = () => {
    setExistingId(0);
    setMatchBanner(null);
    setQuickDoc("");
    setNombrePila("");
    setApellido("");
    setCalle("");
    setNumero("");
    setPiso("");
    setDepto("");
    setTorre("");
    setBarrio("");
    setPais("ARGENTINA");
    setProvincia("CÓRDOBA");
    setLocalidad("RÍO CUARTO");
    setCustomLocalidad(false);
    setCp("5800");
    setCelularCodPais("+549");
    setCelular("");
    setFechaNacimiento("");
    setEmail("");
    setRazonSocial("");
    setCalleFiscal("");
    setNumeroFiscal("");
    setPisoFiscal("");
    setDeptoFiscal("");
    setTorreFiscal("");
    setBarrioFiscal("");
    setPaisFiscal("ARGENTINA");
    setProvinciaFiscal("CÓRDOBA");
    setLocalidadFiscal("RÍO CUARTO");
    setCustomLocalidadFiscal(false);
    setCpFiscal("5800");
    setRespIva("CONSUMIDOR FINAL");
    setTipoDoc("CUIT");
    setNroDoc("");
    setRegimenIibb("NO INSCRIPTO");
    setNroIibb("");
    setPrivacyConsent(false);
    setErrorMsg(null);
    setInfoMsg(null);
    setSubmitted(null);
    setActiveTab("generales");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const effectiveDoc = nroDoc.trim() || quickDoc.trim();
    const docDigits = cleanDigits(effectiveDoc);
    const normalizedEmail = email.trim().toLowerCase();

    if (docDigits.length < 7) {
      setActiveTab("generales");
      setErrorMsg("Ingresá un DNI o CUIT válido.");
      return;
    }
    if (tipoDoc === "CUIT" && docDigits.length === 11 && !validateCuitModulo11(docDigits)) {
      setActiveTab("impositivos");
      setErrorMsg("El CUIT ingresado en Datos Impositivos no es válido.");
      return;
    }
    if (!nombrePila.trim() || !apellido.trim()) {
      setActiveTab("generales");
      setErrorMsg("Completá Nombre y Apellido en Datos Generales.");
      return;
    }
    if (!calle.trim()) {
      setActiveTab("generales");
      setErrorMsg("Completá la Calle en Datos Generales.");
      return;
    }
    if (!localidad.trim()) {
      setActiveTab("generales");
      setErrorMsg("Seleccioná o indicá tu Localidad en Datos Generales.");
      return;
    }
    if (!celular.trim()) {
      setActiveTab("generales");
      setErrorMsg("Ingresá tu número de Teléfono Celular / WhatsApp.");
      return;
    }
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setActiveTab("generales");
      setErrorMsg("Ingresá un correo electrónico válido.");
      return;
    }

    const finalRazonSocial =
      razonSocial.trim().toUpperCase() ||
      `${apellido.trim().toUpperCase()}, ${nombrePila.trim().toUpperCase()}`;
    const finalCalleFiscal = calleFiscal.trim().toUpperCase() || calle.trim().toUpperCase();
    const finalNumeroFiscal = numeroFiscal.trim().toUpperCase() || numero.trim().toUpperCase() || "S/N";
    const finalLocalidadFiscal = localidadFiscal.trim().toUpperCase() || localidad.trim().toUpperCase();

    if (!privacyConsent) {
      setErrorMsg("Confirmá la aceptación de la Política de Privacidad para guardar tus datos.");
      return;
    }

    setSubmitting(true);
    try {
      const fullCelular = `${celularCodPais} ${celular.trim()}`.trim();
      const res = await fetch("/api/registro-cliente", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          honeypot,
          client: {
            id: existingId || undefined,
            nombrePila: nombrePila.trim().toUpperCase(),
            apellido: apellido.trim().toUpperCase(),
            calle: calle.trim().toUpperCase(),
            numero: numero.trim().toUpperCase() || "S/N",
            piso: piso.trim().toUpperCase(),
            depto: depto.trim().toUpperCase(),
            torre: torre.trim().toUpperCase(),
            barrio: barrio.trim().toUpperCase(),
            pais: pais.trim().toUpperCase(),
            provincia: provincia.trim().toUpperCase(),
            localidad: localidad.trim().toUpperCase(),
            cp: cp.trim().toUpperCase(),
            celular: fullCelular,
            fechaNacimiento: fechaNacimiento.trim(),
            email: normalizedEmail,
            razonSocial: finalRazonSocial,
            calleFiscal: finalCalleFiscal,
            numeroFiscal: finalNumeroFiscal,
            pisoFiscal: (pisoFiscal || piso).trim().toUpperCase(),
            deptoFiscal: (deptoFiscal || depto).trim().toUpperCase(),
            torreFiscal: (torreFiscal || torre).trim().toUpperCase(),
            barrioFiscal: (barrioFiscal || barrio).trim().toUpperCase(),
            paisFiscal: (paisFiscal || pais).trim().toUpperCase(),
            provinciaFiscal: (provinciaFiscal || provincia).trim().toUpperCase(),
            localidadFiscal: finalLocalidadFiscal,
            cpFiscal: (cpFiscal || cp).trim().toUpperCase(),
            respIva,
            tipoDoc,
            nroDoc: docDigits.length === 11 ? formatCuit(docDigits) : effectiveDoc.toUpperCase(),
            regimenIibb,
            nroIibb: nroIibb.trim().toUpperCase(),
          },
        }),
      });

      const data = await res.json();
      if (!res.ok || !data?.ok || !data?.client) {
        setErrorMsg(data?.message || "No se pudieron guardar los datos. Intentá nuevamente.");
        return;
      }

      setSubmitted({
        codigo: Number(data.client.codigo || 0),
        nombre: String(data.client.nombre || ""),
        razonSocial: String(data.client.razonSocial || finalRazonSocial),
        nroDoc: String(data.client.nroDoc || effectiveDoc),
        respIva: String(data.client.respIva || respIva),
        email: String(data.client.email || normalizedEmail).toLowerCase(),
        localidad: String(data.client.localidad || localidad),
        provincia: String(data.client.provincia || provincia),
        isNew: Boolean(data.isNew),
      });
    } catch {
      setErrorMsg("Error de conexión al guardar los datos. Verificá tu conexión e intentá nuevamente.");
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="ms-card-surface rounded-3xl border-2 border-[var(--color-menta)] bg-[var(--color-petroleo)] p-6 sm:p-10 text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--color-menta)] text-[var(--color-petroleo)]">
          <CheckCircle2 className="h-9 w-9 stroke-[2.5]" />
        </div>

        <h2 className="mt-5 text-2xl sm:text-3xl font-extrabold text-[var(--color-blanco)]">
          {submitted.isNew
            ? "Tus datos fueron registrados"
            : "Tus datos fueron actualizados"}
        </h2>

        <p className="mx-auto mt-2 max-w-lg text-sm text-[var(--color-blanco)]/80">
          Ya quedaste cargado en nuestro sistema para emitir tu presupuesto o comenzar a facturar.
        </p>

        <div className="mx-auto mt-6 max-w-xl rounded-2xl border border-[var(--color-blanco)]/15 bg-[var(--color-blanco)]/[0.04] p-5 text-left text-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-menta)]">
                Código Cliente
              </span>
              <span className="font-extrabold text-[var(--color-blanco)]">
                #{submitted.codigo}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-menta)]">
                Documento
              </span>
              <span className="font-bold text-[var(--color-blanco)]">
                {submitted.nroDoc}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-menta)]">
                Razón Social
              </span>
              <span className="font-bold text-[var(--color-blanco)]">
                {submitted.razonSocial}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-menta)]">
                Condición IVA
              </span>
              <span className="font-bold text-[var(--color-blanco)]">
                {submitted.respIva}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-menta)]">
                E-mail
              </span>
              <span className="font-medium text-[var(--color-blanco)]">
                {submitted.email}
              </span>
            </div>
            <div>
              <span className="block text-[11px] font-bold uppercase tracking-wider text-[var(--color-menta)]">
                Localidad
              </span>
              <span className="font-medium text-[var(--color-blanco)]">
                {submitted.localidad}, {submitted.provincia}
              </span>
            </div>
          </div>
        </div>

        <div className="mx-auto mt-7 grid max-w-md grid-cols-1 gap-3 sm:grid-cols-2">
          <Link
            href="/"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-menta)] px-5 text-sm font-extrabold text-[var(--color-petroleo)] transition-colors hover:bg-[var(--color-blanco)]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Volver al sitio</span>
          </Link>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--color-menta)] bg-[var(--color-blanco)]/5 px-5 text-sm font-extrabold text-[var(--color-blanco)] transition-colors hover:bg-[var(--color-menta)] hover:text-[var(--color-petroleo)]"
          >
            <span>Registrar otro cliente</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ms-card-surface rounded-3xl border border-[var(--color-menta)]/45 bg-[var(--color-petroleo)] p-5 sm:p-8">
      {matchBanner && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl border border-[var(--color-menta)] bg-[var(--color-menta)]/10 p-4 text-xs sm:text-sm">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-menta)]" />
          <div>
            <p className="font-extrabold text-[var(--color-menta)]">{matchBanner.title}</p>
            <p className="mt-0.5 text-[var(--color-blanco)]/85">{matchBanner.detail}</p>
          </div>
        </div>
      )}

      {infoMsg && (
        <div className="mb-5 flex items-center gap-2.5 rounded-xl border border-[var(--color-blanco)]/20 bg-[var(--color-blanco)]/5 px-4 py-3 text-xs sm:text-sm text-[var(--color-blanco)]/85">
          <AlertCircle className="h-4 w-4 shrink-0 text-[var(--color-menta)]" />
          <span>{infoMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="mb-5 flex items-center gap-2.5 rounded-xl border border-[var(--color-blanco)] bg-[var(--color-blanco)]/12 px-4 py-3 text-xs sm:text-sm font-semibold text-[var(--color-blanco)]"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-[var(--color-menta)]" />
          <span>{errorMsg}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <input
          type="text"
          name="website_url"
          tabIndex={-1}
          autoComplete="off"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
          className="sr-only"
          aria-hidden="true"
        />

        {/* Solapas idénticas a la ficha del ERP */}
        <div
          role="tablist"
          aria-label="Secciones del registro de clientes"
          className="grid grid-cols-2 gap-3"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "generales"}
            onClick={() => setActiveTab("generales")}
            className={`h-12 w-full cursor-pointer rounded-xl border px-4 text-xs sm:text-sm font-extrabold transition-all ${
              activeTab === "generales"
                ? "border-[var(--color-menta)] bg-[var(--color-menta)] text-[var(--color-petroleo)]"
                : "border-[var(--color-blanco)]/20 bg-[var(--color-blanco)]/[0.04] text-[var(--color-blanco)] hover:border-[var(--color-menta)]"
            }`}
          >
            1. Datos Generales
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "impositivos"}
            onClick={handleGoToImpositivos}
            className={`h-12 w-full cursor-pointer rounded-xl border px-4 text-xs sm:text-sm font-extrabold transition-all ${
              activeTab === "impositivos"
                ? "border-[var(--color-menta)] bg-[var(--color-menta)] text-[var(--color-petroleo)]"
                : "border-[var(--color-blanco)]/20 bg-[var(--color-blanco)]/[0.04] text-[var(--color-blanco)] hover:border-[var(--color-menta)]"
            }`}
          >
            2. Datos Impositivos
          </button>
        </div>

        {/* SOLAPA 1: DATOS GENERALES */}
        {activeTab === "generales" && (
          <fieldset className="space-y-4 rounded-2xl border border-[var(--color-blanco)]/15 bg-[var(--color-blanco)]/[0.02] p-4 sm:p-6">
            <legend className="px-2 text-xs font-extrabold uppercase tracking-wider text-[var(--color-menta)]">
              Datos Personales
            </legend>

            {/* Fila 1: DNI / CUIT + Nombre + Apellido */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div>
                <label htmlFor="reg-quick-doc" className={LABEL_CLASS}>
                  * DNI o CUIT
                </label>
                <div className="flex gap-2">
                  <input
                    id="reg-quick-doc"
                    type="text"
                    value={quickDoc}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase();
                      setQuickDoc(v);
                      setNroDoc(v);
                      const d = cleanDigits(v);
                      if (d.length === 11) setTipoDoc("CUIT");
                      else if (d.length >= 7 && d.length <= 8) setTipoDoc("DNI");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleLookupDoc(quickDoc);
                      }
                    }}
                    placeholder="DNI o CUIT sin espacios"
                    maxLength={20}
                    className={`${INPUT_CLASS} font-mono uppercase`}
                  />
                  <button
                    type="button"
                    disabled={lookupLoading}
                    onClick={() => handleLookupDoc(quickDoc)}
                    title="Consultar en MiniSistema / Padrón ARCA"
                    aria-label="Consultar DNI o CUIT en padrón"
                    className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--color-menta)] bg-[var(--color-menta)] text-[var(--color-petroleo)] transition-colors hover:bg-[var(--color-blanco)] disabled:opacity-60"
                  >
                    {lookupLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4 stroke-[2.5]" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="reg-nombre" className={LABEL_CLASS}>
                  * Nombre
                </label>
                <input
                  id="reg-nombre"
                  type="text"
                  required
                  autoComplete="given-name"
                  value={nombrePila}
                  onChange={(e) => setNombrePila(e.target.value.toUpperCase())}
                  placeholder="EJ: MARTÍN"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>

              <div>
                <label htmlFor="reg-apellido" className={LABEL_CLASS}>
                  * Apellido
                </label>
                <input
                  id="reg-apellido"
                  type="text"
                  required
                  autoComplete="family-name"
                  value={apellido}
                  onChange={(e) => setApellido(e.target.value.toUpperCase())}
                  placeholder="EJ: GÓMEZ"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
            </div>

            {/* Fila 2: Domicilio */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
              <div>
                <label htmlFor="reg-calle" className={LABEL_CLASS}>
                  * Calle
                </label>
                <input
                  id="reg-calle"
                  type="text"
                  required
                  autoComplete="street-address"
                  value={calle}
                  onChange={(e) => setCalle(e.target.value.toUpperCase())}
                  placeholder="EJ: SAN MARTÍN"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-numero" className={LABEL_CLASS}>
                  * Número
                </label>
                <input
                  id="reg-numero"
                  type="text"
                  value={numero}
                  onChange={(e) => setNumero(e.target.value.toUpperCase())}
                  placeholder="S/N"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-piso" className={LABEL_CLASS}>
                  Piso
                </label>
                <input
                  id="reg-piso"
                  type="text"
                  value={piso}
                  onChange={(e) => setPiso(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-depto" className={LABEL_CLASS}>
                  Depto.
                </label>
                <input
                  id="reg-depto"
                  type="text"
                  value={depto}
                  onChange={(e) => setDepto(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-torre" className={LABEL_CLASS}>
                  Torre
                </label>
                <input
                  id="reg-torre"
                  type="text"
                  value={torre}
                  onChange={(e) => setTorre(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-barrio" className={LABEL_CLASS}>
                  Barrio
                </label>
                <input
                  id="reg-barrio"
                  type="text"
                  value={barrio}
                  onChange={(e) => setBarrio(e.target.value.toUpperCase())}
                  placeholder="EJ: CENTRO"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
            </div>

            {/* Fila 3: País, Provincia, Localidad, C.P. */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="reg-pais" className={LABEL_CLASS}>
                  * País
                </label>
                <select
                  id="reg-pais"
                  value={pais}
                  onChange={(e) => setPais(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {catalogs.paises.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-provincia" className={LABEL_CLASS}>
                  * Provincia
                </label>
                <select
                  id="reg-provincia"
                  value={provincia}
                  onChange={(e) => handleProvinciaChange(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {catalogs.provincias.map((prov) => (
                    <option key={prov} value={prov}>
                      {prov}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-localidad" className={LABEL_CLASS}>
                  * Localidad
                </label>
                {customLocalidad || localidadesPersonal.length === 0 ? (
                  <div className="flex gap-2">
                    <input
                      id="reg-localidad"
                      type="text"
                      required
                      value={localidad}
                      onChange={(e) => setLocalidad(e.target.value.toUpperCase())}
                      placeholder="INGRESÁ TU LOCALIDAD"
                      className={`${INPUT_CLASS} uppercase`}
                    />
                    {localidadesPersonal.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCustomLocalidad(false);
                          setLocalidad(localidadesPersonal[0].nombre);
                        }}
                        className="h-11 shrink-0 cursor-pointer rounded-xl border border-[var(--color-blanco)]/20 px-3 text-xs font-bold text-[var(--color-menta)] hover:border-[var(--color-menta)]"
                      >
                        Lista
                      </button>
                    )}
                  </div>
                ) : (
                  <select
                    id="reg-localidad"
                    value={localidad}
                    onChange={(e) => handleLocalidadSelect(e.target.value)}
                    className={SELECT_CLASS}
                  >
                    {!localidadesPersonal.some((l) => l.nombre === localidad) && localidad && (
                      <option value={localidad}>{localidad}</option>
                    )}
                    {localidadesPersonal.map((loc) => (
                      <option key={loc.nombre} value={loc.nombre}>
                        {loc.nombre}
                      </option>
                    ))}
                    <option value="__OTHER__">+ OTRA LOCALIDAD...</option>
                  </select>
                )}
              </div>

              <div>
                <label htmlFor="reg-cp" className={LABEL_CLASS}>
                  C.P.
                </label>
                <input
                  id="reg-cp"
                  type="text"
                  autoComplete="postal-code"
                  value={cp}
                  onChange={(e) => setCp(e.target.value.toUpperCase())}
                  placeholder="5800"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
            </div>

            {/* Fila 4: Celular, Fecha Nacimiento (opcional), E-mail */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div>
                <label htmlFor="reg-celular" className={LABEL_CLASS}>
                  * Teléfono Celular / WhatsApp
                </label>
                <div className="flex gap-2">
                  <select
                    aria-label="Código de país"
                    value={celularCodPais}
                    onChange={(e) => setCelularCodPais(e.target.value)}
                    className="h-11 w-28 shrink-0 rounded-xl border border-[var(--color-blanco)]/25 bg-[var(--color-tapiz,#1C4456)] px-2 text-xs font-bold text-[var(--color-blanco)] [color-scheme:dark] transition-colors focus:border-[var(--color-menta)] focus:outline-none"
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <input
                    id="reg-celular"
                    type="tel"
                    required
                    autoComplete="tel-national"
                    value={celular}
                    onChange={(e) => setCelular(e.target.value)}
                    placeholder="3585XXXXXX"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="reg-email" className={LABEL_CLASS}>
                  * E-mail
                </label>
                <input
                  id="reg-email"
                  type="email"
                  required
                  autoComplete="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={email}
                  onChange={(e) => setEmail(e.target.value.toLowerCase())}
                  placeholder="cliente@correo.com.ar"
                  className={`${INPUT_CLASS} lowercase`}
                />
              </div>

              <div>
                <label htmlFor="reg-fecha-nac" className={LABEL_CLASS}>
                  Fecha de Nacimiento
                </label>
                <input
                  id="reg-fecha-nac"
                  type="date"
                  autoComplete="bday"
                  value={fechaNacimiento}
                  onChange={(e) => setFechaNacimiento(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={handleGoToImpositivos}
                className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-[var(--color-menta)] bg-[var(--color-menta)]/15 px-5 text-xs sm:text-sm font-extrabold text-[var(--color-menta)] transition-colors hover:bg-[var(--color-menta)] hover:text-[var(--color-petroleo)]"
              >
                <span>Continuar a Datos Impositivos</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </fieldset>
        )}

        {/* SOLAPA 2: DATOS IMPOSITIVOS */}
        {activeTab === "impositivos" && (
          <fieldset className="space-y-4 rounded-2xl border border-[var(--color-blanco)]/15 bg-[var(--color-blanco)]/[0.02] p-4 sm:p-6">
            <legend className="px-2 text-xs font-extrabold uppercase tracking-wider text-[var(--color-menta)]">
              Datos Fiscales
            </legend>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => copyPersonalToFiscal(false)}
                className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-[var(--color-menta)]/70 bg-[var(--color-petroleo)] px-4 text-xs font-bold text-[var(--color-menta)] transition-colors hover:bg-[var(--color-menta)] hover:text-[var(--color-petroleo)]"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Repetir Nombre y Domicilio de Datos Personales</span>
              </button>
            </div>

            {/* Razón social */}
            <div>
              <label htmlFor="reg-razon-social" className={LABEL_CLASS}>
                * Razón Social
              </label>
              <input
                id="reg-razon-social"
                type="text"
                required
                value={razonSocial}
                onChange={(e) => setRazonSocial(e.target.value.toUpperCase())}
                placeholder="NOMBRE O RAZÓN SOCIAL PARA FACTURACIÓN"
                className={`${INPUT_CLASS} uppercase`}
              />
            </div>

            {/* Resp. IVA, Tipo Doc., Número con Lupa ARCA */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div>
                <label htmlFor="reg-resp-iva" className={LABEL_CLASS}>
                  * Resp. IVA
                </label>
                <select
                  id="reg-resp-iva"
                  value={respIva}
                  onChange={(e) => setRespIva(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {RESP_IVA_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-tipo-doc" className={LABEL_CLASS}>
                  * Tipo Doc.
                </label>
                <select
                  id="reg-tipo-doc"
                  value={tipoDoc}
                  onChange={(e) => setTipoDoc(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {TIPO_DOC_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-nro-doc" className={LABEL_CLASS}>
                  * Número (CUIT / DNI)
                </label>
                <div className="flex gap-2">
                  <input
                    id="reg-nro-doc"
                    type="text"
                    required
                    value={nroDoc}
                    onChange={(e) => {
                      const v = e.target.value.toUpperCase();
                      setNroDoc(v);
                      setQuickDoc(v);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleLookupDoc(nroDoc);
                      }
                    }}
                    placeholder="00-00000000-0"
                    maxLength={20}
                    className={`${INPUT_CLASS} font-mono uppercase`}
                  />
                  <button
                    type="button"
                    disabled={lookupLoading}
                    onClick={() => handleLookupDoc(nroDoc)}
                    title="Consultar en Padrón ARCA"
                    aria-label="Buscar CUIT en Padrón ARCA"
                    className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--color-menta)] bg-[var(--color-menta)] text-[var(--color-petroleo)] transition-colors hover:bg-[var(--color-blanco)] disabled:opacity-60"
                  >
                    {lookupLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4 stroke-[2.5]" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Domicilio Fiscal */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
              <div>
                <label htmlFor="reg-calle-fiscal" className={LABEL_CLASS}>
                  * Calle Fiscal
                </label>
                <input
                  id="reg-calle-fiscal"
                  type="text"
                  required
                  value={calleFiscal}
                  onChange={(e) => setCalleFiscal(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-numero-fiscal" className={LABEL_CLASS}>
                  * Número
                </label>
                <input
                  id="reg-numero-fiscal"
                  type="text"
                  value={numeroFiscal}
                  onChange={(e) => setNumeroFiscal(e.target.value.toUpperCase())}
                  placeholder="S/N"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-piso-fiscal" className={LABEL_CLASS}>
                  Piso
                </label>
                <input
                  id="reg-piso-fiscal"
                  type="text"
                  value={pisoFiscal}
                  onChange={(e) => setPisoFiscal(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-depto-fiscal" className={LABEL_CLASS}>
                  Depto.
                </label>
                <input
                  id="reg-depto-fiscal"
                  type="text"
                  value={deptoFiscal}
                  onChange={(e) => setDeptoFiscal(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-torre-fiscal" className={LABEL_CLASS}>
                  Torre
                </label>
                <input
                  id="reg-torre-fiscal"
                  type="text"
                  value={torreFiscal}
                  onChange={(e) => setTorreFiscal(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
              <div>
                <label htmlFor="reg-barrio-fiscal" className={LABEL_CLASS}>
                  Barrio
                </label>
                <input
                  id="reg-barrio-fiscal"
                  type="text"
                  value={barrioFiscal}
                  onChange={(e) => setBarrioFiscal(e.target.value.toUpperCase())}
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
            </div>

            {/* País, Provincia, Localidad, C.P. Fiscal */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="reg-pais-fiscal" className={LABEL_CLASS}>
                  * País
                </label>
                <select
                  id="reg-pais-fiscal"
                  value={paisFiscal}
                  onChange={(e) => setPaisFiscal(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {catalogs.paises.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-provincia-fiscal" className={LABEL_CLASS}>
                  * Provincia
                </label>
                <select
                  id="reg-provincia-fiscal"
                  value={provinciaFiscal}
                  onChange={(e) => handleProvinciaFiscalChange(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {catalogs.provincias.map((prov) => (
                    <option key={prov} value={prov}>
                      {prov}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-localidad-fiscal" className={LABEL_CLASS}>
                  * Localidad
                </label>
                {customLocalidadFiscal || localidadesFiscal.length === 0 ? (
                  <div className="flex gap-2">
                    <input
                      id="reg-localidad-fiscal"
                      type="text"
                      required
                      value={localidadFiscal}
                      onChange={(e) => setLocalidadFiscal(e.target.value.toUpperCase())}
                      placeholder="INGRESÁ LOCALIDAD"
                      className={`${INPUT_CLASS} uppercase`}
                    />
                    {localidadesFiscal.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCustomLocalidadFiscal(false);
                          setLocalidadFiscal(localidadesFiscal[0].nombre);
                        }}
                        className="h-11 shrink-0 cursor-pointer rounded-xl border border-[var(--color-blanco)]/20 px-3 text-xs font-bold text-[var(--color-menta)] hover:border-[var(--color-menta)]"
                      >
                        Lista
                      </button>
                    )}
                  </div>
                ) : (
                  <select
                    id="reg-localidad-fiscal"
                    value={localidadFiscal}
                    onChange={(e) => handleLocalidadFiscalSelect(e.target.value)}
                    className={SELECT_CLASS}
                  >
                    {!localidadesFiscal.some((l) => l.nombre === localidadFiscal) &&
                      localidadFiscal && (
                        <option value={localidadFiscal}>{localidadFiscal}</option>
                      )}
                    {localidadesFiscal.map((loc) => (
                      <option key={loc.nombre} value={loc.nombre}>
                        {loc.nombre}
                      </option>
                    ))}
                    <option value="__OTHER__">+ OTRA LOCALIDAD...</option>
                  </select>
                )}
              </div>

              <div>
                <label htmlFor="reg-cp-fiscal" className={LABEL_CLASS}>
                  C.P.
                </label>
                <input
                  id="reg-cp-fiscal"
                  type="text"
                  value={cpFiscal}
                  onChange={(e) => setCpFiscal(e.target.value.toUpperCase())}
                  placeholder="5800"
                  className={`${INPUT_CLASS} uppercase`}
                />
              </div>
            </div>

            {/* Ingresos Brutos (opcional) */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-regimen-iibb" className={LABEL_CLASS}>
                  Régimen IIBB
                </label>
                <select
                  id="reg-regimen-iibb"
                  value={regimenIibb}
                  onChange={(e) => setRegimenIibb(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {REGIMEN_IIBB_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="reg-nro-iibb" className={LABEL_CLASS}>
                  N° Ingresos Brutos
                </label>
                <input
                  id="reg-nro-iibb"
                  type="text"
                  value={nroIibb}
                  onChange={(e) => setNroIibb(e.target.value.toUpperCase())}
                  placeholder="Opcional"
                  className={`${INPUT_CLASS} font-mono uppercase`}
                />
              </div>
            </div>
          </fieldset>
        )}

        {/* Consentimiento de Privacidad */}
        <div className="flex items-start gap-3 rounded-2xl border border-[var(--color-blanco)]/15 bg-[var(--color-blanco)]/[0.03] p-4">
          <input
            id="reg-privacy-consent"
            type="checkbox"
            checked={privacyConsent}
            onChange={(e) => setPrivacyConsent(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-menta)]"
          />
          <label
            htmlFor="reg-privacy-consent"
            className="text-xs leading-relaxed text-[var(--color-blanco)]/85"
          >
            Autorizo el uso de estos datos para la emisión de presupuestos y facturación conforme a
            la{" "}
            <Link
              href="/privacidad"
              className="font-bold text-[var(--color-menta)] underline underline-offset-2"
            >
              Política de Privacidad
            </Link>
            .
          </label>
        </div>

        {/* Botones hermanos con exacto mismo ancho, alto y bordes redondeados */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[var(--color-menta)] px-6 text-sm font-extrabold uppercase tracking-wide text-[var(--color-petroleo)] transition-colors hover:bg-[var(--color-blanco)] disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Guardando...</span>
              </>
            ) : (
              <span>Guardar Mis Datos</span>
            )}
          </button>

          <Link
            href="/"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-[var(--color-blanco)]/25 bg-[var(--color-blanco)]/5 px-6 text-sm font-extrabold uppercase tracking-wide text-[var(--color-blanco)] transition-colors hover:border-[var(--color-menta)] hover:text-[var(--color-menta)]"
          >
            <span>Cancelar</span>
          </Link>
        </div>
      </form>
    </div>
  );
}
