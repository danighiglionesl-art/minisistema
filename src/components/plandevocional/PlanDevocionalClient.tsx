"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  BookMarked,
  BookOpen,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  Home,
  LayoutGrid,
  Lightbulb,
  List,
  MessageSquareText,
  Monitor,
  Plus,
  Quote,
  Share2,
  Smartphone,
  UserRound,
  X,
} from "lucide-react";
import {
  DAILY_VERSES,
  MONTHS_ES,
  PARSED_DAYS_2027,
  READINGS_2027,
  WEEKDAYS_ES,
  getDateFromDayIndex,
  getDayIndexForDate,
  isDayCompleted,
  type DevocionalUserRecord,
} from "@/lib/plandevocional/readings";
import "./plan-devocional.css";

const STORAGE_DNI_KEY = "ccnv_plan_devocional_dni_v1";

type ActiveTab = "inicio" | "calendario" | "hoy" | "guia";
type AuthStep = "dni" | "register";
type CalMode = "grid" | "list";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

function formatDniDisplay(dni: string): string {
  const digits = dni.replace(/\D/g, "");
  if (!digits) return "";
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function PlanDevocionalClient() {
  const todayDayIndex = useMemo(() => getDayIndexForDate(new Date()), []);
  const initialMonth = useMemo(() => {
    const now = new Date();
    return now.getFullYear() === 2027 ? now.getMonth() : 0;
  }, []);

  const [user, setUser] = useState<DevocionalUserRecord | null>(null);
  const [initializing, setInitializing] = useState(true);

  const [authStep, setAuthStep] = useState<AuthStep>("dni");
  const [dniInput, setDniInput] = useState("");
  const [nombreInput, setNombreInput] = useState("");
  const [apellidoInput, setApellidoInput] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");

  const [activeTab, setActiveTab] = useState<ActiveTab>("inicio");
  const [activeDayIndex, setActiveDayIndex] = useState<number>(todayDayIndex);
  const [currentMonth, setCurrentMonth] = useState<number>(initialMonth);
  const [calMode, setCalMode] = useState<CalMode>("grid");
  const [reflectionInput, setReflectionInput] = useState("");
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalledPwa, setIsInstalledPwa] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);

  const [syncError, setSyncError] = useState("");
  const syncInFlightRef = useRef(false);
  const pendingPayloadRef = useRef<{
    dni: string;
    chaptersDone: Record<string, boolean>;
    notesList: Record<string, string[]>;
  } | null>(null);

  const flushSyncQueue = useCallback(async () => {
    if (syncInFlightRef.current) return;
    const payload = pendingPayloadRef.current;
    if (!payload) return;

    syncInFlightRef.current = true;
    pendingPayloadRef.current = null;
    setSyncError("");
    let failed = false;

    try {
      const res = await fetch("/api/plandevocional", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "sync_progress",
          dni: payload.dni,
          chaptersDone: payload.chaptersDone,
          notesList: payload.notesList,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        failed = true;
        pendingPayloadRef.current = payload;
        setSyncError(
          data?.message || "No se pudo guardar el progreso en la nube."
        );
      }
    } catch {
      failed = true;
      pendingPayloadRef.current = payload;
      setSyncError("Sin conexión. No se pudo sincronizar tu progreso.");
    } finally {
      syncInFlightRef.current = false;
      if (pendingPayloadRef.current && !failed) {
        void flushSyncQueue();
      }
    }
  }, []);

  const queueSync = useCallback(
    (
      dni: string,
      chaptersDone: Record<string, boolean>,
      notesList: Record<string, string[]>
    ) => {
      pendingPayloadRef.current = { dni, chaptersDone, notesList };
      void flushSyncQueue();
    },
    [flushSyncQueue]
  );

  // Register PWA Service Worker & capture install prompt
  useEffect(() => {
    if (typeof window === "undefined") return;

    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone ===
        true;
    setIsInstalledPwa(standalone);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/plandevocional/sw.js", { scope: "/plandevocional" })
        .catch(() => {});
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstallPrompt(null);
      setIsInstalledPwa(true);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  async function handleInstallPwa() {
    if (!installPrompt) return;
    setInstallingPwa(true);
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setIsInstalledPwa(true);
        setInstallPrompt(null);
      }
    } finally {
      setInstallingPwa(false);
    }
  }

  // Auto-load saved DNI on mount
  useEffect(() => {
    let cancelled = false;
    async function restoreSession() {
      try {
        const savedDni =
          typeof window !== "undefined"
            ? window.localStorage.getItem(STORAGE_DNI_KEY) || ""
            : "";
        const clean = savedDni.replace(/\D/g, "");
        if (clean.length >= 6 && clean.length <= 10) {
          const res = await fetch(
            `/api/plandevocional?dni=${encodeURIComponent(clean)}`,
            { cache: "no-store" }
          );
          const data = await res.json().catch(() => null);
          if (!cancelled && res.ok && data?.ok && data.found && data.user) {
            setUser(data.user);
            setDniInput(clean);
          } else if (!cancelled) {
            window.localStorage.removeItem(STORAGE_DNI_KEY);
          }
        }
      } catch {
        // Leave on DNI screen cleanly
      } finally {
        if (!cancelled) setInitializing(false);
      }
    }
    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  const chaptersDone = useMemo(() => user?.chaptersDone ?? {}, [user]);
  const notesList = useMemo(() => user?.notesList ?? {}, [user]);

  const completedDays = useMemo(() => {
    const list: number[] = [];
    for (let i = 0; i < 365; i++) {
      if (isDayCompleted(i, chaptersDone)) {
        list.push(i);
      }
    }
    return list;
  }, [chaptersDone]);

  const completedPct = Math.round((completedDays.length / 365) * 100);

  async function handleLookupDni(e: React.FormEvent) {
    e.preventDefault();
    const clean = dniInput.replace(/\D/g, "");
    if (clean.length < 6 || clean.length > 10) {
      setAuthError("Ingresá un número de DNI válido (6 a 10 dígitos).");
      return;
    }

    setAuthLoading(true);
    setAuthError("");
    try {
      const res = await fetch(
        `/api/plandevocional?dni=${encodeURIComponent(clean)}`,
        { cache: "no-store" }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setAuthError(data?.message || "No se pudo consultar el DNI.");
        return;
      }

      if (data.found && data.user) {
        setUser(data.user);
        setActiveTab("inicio");
        if (typeof window !== "undefined") {
          window.localStorage.setItem(STORAGE_DNI_KEY, data.user.dni);
        }
      } else {
        setDniInput(clean);
        setAuthStep("register");
      }
    } catch {
      setAuthError("Error de conexión al consultar el DNI.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    const clean = dniInput.replace(/\D/g, "");
    const nombre = nombreInput.trim();
    const apellido = apellidoInput.trim();

    if (clean.length < 6 || clean.length > 10) {
      setAuthError("Ingresá un número de DNI válido (6 a 10 dígitos).");
      return;
    }
    if (!nombre || !apellido) {
      setAuthError("Completá tu Nombre y Apellido para registrarte.");
      return;
    }

    setAuthLoading(true);
    setAuthError("");
    try {
      const res = await fetch("/api/plandevocional", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "register",
          dni: clean,
          nombre,
          apellido,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.user) {
        setAuthError(data?.message || "No se pudo completar el registro.");
        return;
      }

      setUser(data.user);
      setActiveTab("inicio");
      setAuthStep("dni");
      setNombreInput("");
      setApellidoInput("");
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_DNI_KEY, data.user.dni);
      }
    } catch {
      setAuthError("Error de conexión al registrar tus datos.");
    } finally {
      setAuthLoading(false);
    }
  }

  function handleChangeDni() {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(STORAGE_DNI_KEY);
    }
    setUser(null);
    setDniInput("");
    setNombreInput("");
    setApellidoInput("");
    setAuthStep("dni");
    setAuthError("");
    setSyncError("");
    setActiveTab("inicio");
  }

  function openTodayView() {
    setActiveDayIndex(todayDayIndex);
    setActiveTab("hoy");
  }

  function openSpecificDay(dIdx: number) {
    setActiveDayIndex(dIdx);
    setActiveTab("hoy");
  }

  function changeActiveDay(delta: number) {
    setActiveDayIndex((prev) => Math.max(0, Math.min(364, prev + delta)));
  }

  function toggleChapter(dayIdx: number, chapIdx: number) {
    if (!user) return;
    const key = `${dayIdx}_${chapIdx}`;
    const nextChaptersDone: Record<string, boolean> = { ...user.chaptersDone };
    if (nextChaptersDone[key]) {
      delete nextChaptersDone[key];
    } else {
      nextChaptersDone[key] = true;
    }
    const nextUser: DevocionalUserRecord = {
      ...user,
      chaptersDone: nextChaptersDone,
    };
    setUser(nextUser);
    queueSync(user.dni, nextChaptersDone, user.notesList);
  }

  function handleAddReflection() {
    if (!user) return;
    const txt = reflectionInput.trim();
    if (!txt) return;
    const dayKey = String(activeDayIndex);
    const currentNotes = user.notesList[dayKey] || [];
    const nextNotesList: Record<string, string[]> = {
      ...user.notesList,
      [dayKey]: [...currentNotes, txt],
    };
    const nextUser: DevocionalUserRecord = {
      ...user,
      notesList: nextNotesList,
    };
    setUser(nextUser);
    setReflectionInput("");
    queueSync(user.dni, user.chaptersDone, nextNotesList);
  }

  function handleDeleteReflection(nIdx: number) {
    if (!user) return;
    const dayKey = String(activeDayIndex);
    const currentNotes = [...(user.notesList[dayKey] || [])];
    currentNotes.splice(nIdx, 1);
    const nextNotesList: Record<string, string[]> = { ...user.notesList };
    if (currentNotes.length > 0) {
      nextNotesList[dayKey] = currentNotes;
    } else {
      delete nextNotesList[dayKey];
    }
    const nextUser: DevocionalUserRecord = {
      ...user,
      notesList: nextNotesList,
    };
    setUser(nextUser);
    queueSync(user.dni, user.chaptersDone, nextNotesList);
  }

  function handleShareWhatsApp() {
    const inputTxt = reflectionInput.trim();
    const savedNotes = notesList[String(activeDayIndex)] || [];
    const reading = READINGS_2027[activeDayIndex];
    const finalNote =
      inputTxt || (savedNotes.length > 0 ? savedNotes[savedNotes.length - 1] : "");

    const msg = finalNote
      ? `*Plan Devocional 2027 • Día ${activeDayIndex + 1}* (${reading})\n\n*Mi reflexión:* ${finalNote}`
      : `*Plan Devocional 2027 • Día ${activeDayIndex + 1}* (${reading})\n\n¡Lectura de hoy completada!`;
    const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  // Active Day Computed Data
  const activeDate = getDateFromDayIndex(activeDayIndex);
  const activeChapters = PARSED_DAYS_2027[activeDayIndex] || [];
  const activeFirstBook = activeChapters[0]
    ? activeChapters[0].replace(/\s+\d+$/, "")
    : "";
  const activeVerse = DAILY_VERSES[activeDayIndex % DAILY_VERSES.length];
  const activeDoneCount = activeChapters.reduce(
    (acc, _, idx) => acc + (chaptersDone[`${activeDayIndex}_${idx}`] ? 1 : 0),
    0
  );
  const activeChapPct =
    activeChapters.length > 0
      ? Math.round((activeDoneCount / activeChapters.length) * 100)
      : 0;
  const activeDayNotes = notesList[String(activeDayIndex)] || [];

  // Calendar Computed Data
  const calData = useMemo(() => {
    const firstDay = new Date(2027, currentMonth, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(2027, currentMonth + 1, 0).getDate();
    const janStart = new Date(2027, 0, 1);
    const monthStartIdx = Math.round(
      (firstDay.getTime() - janStart.getTime()) / 86400000
    );
    return { startWeekday, daysInMonth, monthStartIdx };
  }, [currentMonth]);

  return (
    <div className="pd-root">
      <header className="pd-header">
        <div className="pd-header-brand">
          <div className="pd-header-logo" aria-hidden="true">
            <img src="/brand/isotipo-nav.png" alt="" />
          </div>
          <div>
            <span className="pd-header-title">Plan Devocional 2027</span>
            <span className="pd-header-sub">Centro Cristiano Nueva Vida</span>
          </div>
        </div>
        <div className="pd-header-right">
          <div className="pd-progress-pill">{completedDays.length} / 365</div>
          {user && (
            <button
              type="button"
              className="pd-switch-btn"
              onClick={handleChangeDni}
            >
              <ArrowLeftRight size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Cambiar DNI</span>
            </button>
          )}
        </div>
      </header>

      {initializing ? (
        <main className="pd-view">
          <div className="pd-auth-card" style={{ textAlign: "center" }}>
            <div
              className="pd-auth-title"
              style={{ marginBottom: 0, justifyContent: "center" }}
            >
              Cargando Plan Devocional...
            </div>
          </div>
        </main>
      ) : !user ? (
        <main className="pd-view">
          <div className="pd-hero-card">
            <div className="pd-hero-kicker">CENTRO CRISTIANO NUEVA VIDA</div>
            <h1 className="pd-hero-title">
              Plan Devocional<span>2027</span>
            </h1>
            <p className="pd-hero-desc" style={{ marginBottom: 0 }}>
              Una aventura de 365 días a través de la Palabra de Dios, siguiendo
              el modelo de la iglesia primitiva.
            </p>
          </div>

          <div className="pd-auth-card">
            <h2 className="pd-auth-title">
              <UserRound size={18} strokeWidth={2.2} aria-hidden="true" />
              <span>
                {authStep === "dni"
                  ? "Ingresá con tu DNI"
                  : "Completá tu registro"}
              </span>
            </h2>

            {authError && (
              <div className="pd-alert-error" role="alert">
                <span>{authError}</span>
              </div>
            )}

            {authStep === "dni" ? (
              <form onSubmit={handleLookupDni}>
                <div className="pd-form-group">
                  <label htmlFor="pd-dni-input" className="pd-form-label">
                    Número de DNI
                  </label>
                  <input
                    id="pd-dni-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    className="pd-input"
                    placeholder="Ej: 32.456.789"
                    value={formatDniDisplay(dniInput)}
                    onChange={(e) => {
                      setDniInput(e.target.value.replace(/\D/g, "").slice(0, 10));
                      setAuthError("");
                    }}
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="pd-btn-primary"
                  disabled={authLoading}
                >
                  {authLoading ? "Consultando..." : "Continuar"}
                </button>
              </form>
            ) : (
              <form onSubmit={handleRegister}>
                <div className="pd-alert-info">
                  DNI {formatDniDisplay(dniInput)} nuevo. Ingresá tu Nombre y
                  Apellido para comenzar.
                </div>

                <div className="pd-form-group">
                  <label htmlFor="pd-dni-readonly" className="pd-form-label">
                    Número de DNI
                  </label>
                  <input
                    id="pd-dni-readonly"
                    type="text"
                    className="pd-input"
                    value={formatDniDisplay(dniInput)}
                    readOnly
                  />
                </div>

                <div className="pd-two-col">
                  <div className="pd-form-group">
                    <label htmlFor="pd-nombre-input" className="pd-form-label">
                      Nombre
                    </label>
                    <input
                      id="pd-nombre-input"
                      type="text"
                      autoComplete="given-name"
                      className="pd-input"
                      placeholder="Tu nombre"
                      value={nombreInput}
                      onChange={(e) => {
                        setNombreInput(e.target.value);
                        setAuthError("");
                      }}
                      required
                    />
                  </div>
                  <div className="pd-form-group">
                    <label htmlFor="pd-apellido-input" className="pd-form-label">
                      Apellido
                    </label>
                    <input
                      id="pd-apellido-input"
                      type="text"
                      autoComplete="family-name"
                      className="pd-input"
                      placeholder="Tu apellido"
                      value={apellidoInput}
                      onChange={(e) => {
                        setApellidoInput(e.target.value);
                        setAuthError("");
                      }}
                      required
                    />
                  </div>
                </div>

                <div className="pd-two-col" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="pd-btn-outline"
                    disabled={authLoading}
                    onClick={() => {
                      setAuthStep("dni");
                      setAuthError("");
                    }}
                  >
                    Volver
                  </button>
                  <button
                    type="submit"
                    className="pd-btn-primary"
                    disabled={authLoading}
                  >
                    {authLoading ? "Guardando..." : "Registrarme"}
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="pd-verse-card">
            <strong>Nuestro propósito • Hechos 2:42</strong>
            “Y perseveraban en la doctrina de los apóstoles, en la comunión unos
            con otros, en el partimiento del pan y en las oraciones.”
          </div>
        </main>
      ) : (
        <>
          {syncError && (
            <div className="pd-view" style={{ paddingBottom: 0 }}>
              <div className="pd-alert-error" role="alert">
                <span>{syncError}</span>
                <button
                  type="button"
                  className="pd-retry-btn"
                  onClick={() => {
                    setSyncError("");
                    void flushSyncQueue();
                  }}
                >
                  Reintentar
                </button>
              </div>
            </div>
          )}

          {/* VIEW 1: INICIO */}
          {activeTab === "inicio" && (
            <main className="pd-view">
              <div className="pd-hero-card">
                <div className="pd-hero-kicker">
                  {user.nombre} {user.apellido} · DNI {formatDniDisplay(user.dni)}
                </div>
                <h1 className="pd-hero-title">
                  Plan Devocional<span>2027</span>
                </h1>
                <p className="pd-hero-desc">
                  Una aventura de 365 días a través de la Palabra de Dios,
                  siguiendo el modelo de la iglesia primitiva.
                </p>
                <div className="pd-hero-actions">
                  <button
                    type="button"
                    className="pd-btn-primary"
                    onClick={openTodayView}
                  >
                    <BookOpen size={18} strokeWidth={2.2} aria-hidden="true" />
                    <span>Lectura de hoy</span>
                  </button>
                  <button
                    type="button"
                    className="pd-btn-secondary"
                    onClick={() => setActiveTab("calendario")}
                  >
                    <CalendarDays size={18} strokeWidth={2} aria-hidden="true" />
                    <span>Ver el Plan Completo</span>
                  </button>
                </div>
              </div>

              <div className="pd-stat-card">
                <div className="pd-stat-row">
                  <span className="pd-stat-label">
                    <BookMarked size={16} strokeWidth={2.2} aria-hidden="true" />
                    <span>Tu progreso anual</span>
                  </span>
                  <span>
                    {completedPct}% ({completedDays.length} de 365 días)
                  </span>
                </div>
                <div className="pd-progress-bar-bg">
                  <div
                    className="pd-progress-bar-fill"
                    style={{ width: `${completedPct}%` }}
                  />
                </div>
              </div>

              <div className="pd-stat-card">
                <div className="pd-stat-row" style={{ marginBottom: 4 }}>
                  <span className="pd-stat-label">
                    <CheckCircle2 size={16} strokeWidth={2.2} aria-hidden="true" />
                    <span>Días cumplidos</span>
                  </span>
                  <span>{completedDays.length}</span>
                </div>
                {completedDays.length === 0 ? (
                  <p className="pd-completed-empty">
                    Todavía no registrás días cumplidos.
                  </p>
                ) : (
                  <div className="pd-completed-list">
                    {completedDays.map((dIdx) => {
                      const dObj = getDateFromDayIndex(dIdx);
                      return (
                        <button
                          key={dIdx}
                          type="button"
                          className="pd-list-item completed"
                          onClick={() => openSpecificDay(dIdx)}
                        >
                          <div>
                            <div className="pd-list-date">
                              Día {dIdx + 1} · {WEEKDAYS_ES[dObj.getDay()]}{" "}
                              {dObj.getDate()} de {MONTHS_ES[dObj.getMonth()]}
                            </div>
                            <div className="pd-list-reading">
                              {READINGS_2027[dIdx]}
                            </div>
                          </div>
                          <div className="pd-checkbox-circle">
                            <Check size={15} strokeWidth={2.8} aria-hidden="true" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="pd-verse-card">
                <strong>Nuestro propósito • Hechos 2:42</strong>
                “Y perseveraban en la doctrina de los apóstoles, en la comunión
                unos con otros, en el partimiento del pan y en las oraciones.”
              </div>
            </main>
          )}

          {/* VIEW 2: CALENDARIO */}
          {activeTab === "calendario" && (
            <section className="pd-view">
              <div className="pd-cal-controls">
                <div className="pd-month-nav">
                  <button
                    type="button"
                    className="pd-icon-btn"
                    onClick={() => setCurrentMonth((m) => (m + 11) % 12)}
                    aria-label="Mes anterior"
                  >
                    <ChevronLeft size={19} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                  <div className="pd-month-label">
                    {MONTHS_ES[currentMonth]} 2027
                  </div>
                  <button
                    type="button"
                    className="pd-icon-btn"
                    onClick={() => setCurrentMonth((m) => (m + 1) % 12)}
                    aria-label="Mes siguiente"
                  >
                    <ChevronRight size={19} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                </div>
                <div className="pd-view-toggle">
                  <button
                    type="button"
                    className={`pd-toggle-btn ${calMode === "grid" ? "active" : ""}`}
                    onClick={() => setCalMode("grid")}
                    aria-label="Vista grilla"
                  >
                    <LayoutGrid size={16} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={`pd-toggle-btn ${calMode === "list" ? "active" : ""}`}
                    onClick={() => setCalMode("list")}
                    aria-label="Vista lista"
                  >
                    <List size={16} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {calMode === "grid" ? (
                <div className="pd-cal-card">
                  <div className="pd-weekdays-grid">
                    <div>Dom</div>
                    <div>Lun</div>
                    <div>Mar</div>
                    <div>Mié</div>
                    <div>Jue</div>
                    <div>Vie</div>
                    <div>Sáb</div>
                  </div>
                  <div className="pd-days-grid">
                    {Array.from({ length: calData.startWeekday }).map((_, i) => (
                      <div key={`empty-${i}`} className="pd-day-tile empty" />
                    ))}
                    {Array.from({ length: calData.daysInMonth }).map((_, idx) => {
                      const dayNum = idx + 1;
                      const dIdx = calData.monthStartIdx + idx;
                      const done = isDayCompleted(dIdx, chaptersDone);
                      const isToday = dIdx === todayDayIndex;
                      const cls = [
                        "pd-day-tile",
                        isToday ? "today" : "",
                        done ? "completed" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      return (
                        <button
                          key={dIdx}
                          type="button"
                          className={cls}
                          onClick={() => openSpecificDay(dIdx)}
                        >
                          <span>{dayNum}</span>
                          {done && (
                            <span className="pd-check-mark" aria-hidden="true">
                              <Check size={11} strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <div className="pd-legend-row">
                    <div className="pd-legend-item">
                      <span className="pd-dot-done" /> Completado
                    </div>
                    <div className="pd-legend-item">
                      <span className="pd-dot-today" /> Hoy
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  {Array.from({ length: calData.daysInMonth }).map((_, idx) => {
                    const dayNum = idx + 1;
                    const dIdx = calData.monthStartIdx + idx;
                    const dObj = getDateFromDayIndex(dIdx);
                    const done = isDayCompleted(dIdx, chaptersDone);
                    return (
                      <button
                        key={dIdx}
                        type="button"
                        className={`pd-list-item ${done ? "completed strike-done" : ""}`}
                        onClick={() => openSpecificDay(dIdx)}
                      >
                        <div>
                          <div className="pd-list-date">
                            {WEEKDAYS_ES[dObj.getDay()]} {dayNum} de{" "}
                            {MONTHS_ES[currentMonth]} • Día {dIdx + 1}
                          </div>
                          <div className="pd-list-reading">
                            {READINGS_2027[dIdx]}
                          </div>
                        </div>
                        <div className="pd-checkbox-circle">
                          {done && (
                            <Check size={15} strokeWidth={2.8} aria-hidden="true" />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* VIEW 3: HOY */}
          {activeTab === "hoy" && (
            <section className="pd-view">
              <div className="pd-day-switcher">
                <button
                  type="button"
                  className="pd-icon-btn"
                  onClick={() => changeActiveDay(-1)}
                  aria-label="Día anterior"
                >
                  <ChevronLeft size={19} strokeWidth={2.4} aria-hidden="true" />
                </button>
                <div className="pd-day-switcher-center">
                  <span className="pd-day-switcher-book">{activeFirstBook}</span>
                  <span className="pd-day-switcher-num">
                    Día {activeDayIndex + 1}
                  </span>
                  <span className="pd-day-switcher-date">
                    {WEEKDAYS_ES[activeDate.getDay()]}, {activeDate.getDate()} de{" "}
                    {MONTHS_ES[activeDate.getMonth()]} de 2027
                  </span>
                </div>
                <button
                  type="button"
                  className="pd-icon-btn"
                  onClick={() => changeActiveDay(1)}
                  aria-label="Día siguiente"
                >
                  <ChevronRight size={19} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </div>

              <div className="pd-quote-banner">
                <Quote
                  size={18}
                  strokeWidth={2.2}
                  className="pd-quote-icon"
                  aria-hidden="true"
                />
                <div className="pd-quote-text">
                  <span>{activeVerse.text}</span> —{" "}
                  <span className="pd-quote-ref">{activeVerse.ref}</span>
                </div>
              </div>

              <div className="pd-chapters-box">
                <div className="pd-chapters-header">
                  <span className="pd-chapters-title">Capítulos del día</span>
                  <span className="pd-chapters-count">
                    {activeDoneCount} de {activeChapters.length} leídos
                  </span>
                </div>
                <div className="pd-chap-progress-bar">
                  <div
                    className={`pd-chap-progress-fill ${
                      activeDoneCount === activeChapters.length &&
                      activeChapters.length > 0
                        ? "all-done"
                        : ""
                    }`}
                    style={{ width: `${activeChapPct}%` }}
                  />
                </div>
                <div>
                  {activeChapters.map((chapTitle, cIdx) => {
                    const key = `${activeDayIndex}_${cIdx}`;
                    const isDone = !!chaptersDone[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`pd-chapter-row ${isDone ? "done" : ""}`}
                        onClick={() => toggleChapter(activeDayIndex, cIdx)}
                      >
                        <div className="pd-chap-checkbox">
                          {isDone && (
                            <Check size={14} strokeWidth={3} aria-hidden="true" />
                          )}
                        </div>
                        <div className="pd-chap-info">
                          <span className="pd-chap-name">{chapTitle}</span>
                          <span className="pd-chap-status">
                            {isDone ? "Leído" : "Pendiente"}
                          </span>
                        </div>
                        {isDone && (
                          <div className="pd-chap-right-tick" aria-hidden="true">
                            <Check size={16} strokeWidth={2.8} />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pd-reflection-box">
                <h3 className="pd-reflection-title">
                  <MessageSquareText
                    size={17}
                    strokeWidth={2.2}
                    aria-hidden="true"
                  />
                  <span>Reflexiones de la lectura de hoy</span>
                  <span className="pd-reflection-count-badge">
                    ({activeDayNotes.length})
                  </span>
                </h3>
                <textarea
                  className="pd-reflection-textarea"
                  placeholder="Escribí acá una frase que te impactó, una verdad o una oración para recordar hoy..."
                  value={reflectionInput}
                  onChange={(e) => setReflectionInput(e.target.value)}
                />
                <div className="pd-reflection-actions">
                  <button
                    type="button"
                    className="pd-btn-save-note"
                    onClick={handleAddReflection}
                  >
                    <Plus size={16} strokeWidth={2.4} aria-hidden="true" />
                    <span>Guardar reflexión</span>
                  </button>
                  <button
                    type="button"
                    className="pd-btn-share-wa"
                    onClick={handleShareWhatsApp}
                  >
                    <Share2 size={15} strokeWidth={2.4} aria-hidden="true" />
                    <span>Compartir en grupo</span>
                  </button>
                </div>
                {activeDayNotes.length > 0 && (
                  <div className="pd-notes-history">
                    {activeDayNotes.map((noteTxt, nIdx) => (
                      <div key={nIdx} className="pd-note-entry">
                        <span>{noteTxt}</span>
                        <button
                          type="button"
                          className="pd-note-del-btn"
                          onClick={() => handleDeleteReflection(nIdx)}
                          title="Borrar"
                          aria-label="Borrar reflexión"
                        >
                          <X size={14} strokeWidth={2.4} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* VIEW 4: GUÍA Y TIPS */}
          {activeTab === "guia" && (
            <section className="pd-view">
              <div className="pd-guide-card">
                <h3 className="pd-guide-title">
                  <span className="pd-guide-icon" aria-hidden="true">
                    <Compass size={16} strokeWidth={2.2} />
                  </span>
                  <span>Ritmo Devocional Diario</span>
                </h3>
                <ol>
                  <li>
                    <strong>Silencio y Entrega (1 min):</strong> Rendí tus
                    preocupaciones y pedí luz al Espíritu Santo.
                  </li>
                  <li>
                    <strong>Lectura:</strong> Leé los capítulos asignados para
                    hoy.
                  </li>
                  <li>
                    <strong>Retener y Aplicar (2 min):</strong> Anotá una frase o
                    paso de obediencia en tus reflexiones.
                  </li>
                  <li>
                    <strong>Orar la Palabra:</strong> Convertí lo leído en
                    gratitud, confesión o petición.
                  </li>
                  <li>
                    <strong>Intercesión:</strong> Orá por 5 personas que
                    necesiten conocer a Cristo.
                  </li>
                  <li>
                    <strong>Comunión:</strong> Compartí tu reflexión con tu grupo
                    de hogar.
                  </li>
                </ol>
              </div>

              <div className="pd-guide-card">
                <h3 className="pd-guide-title">
                  <span className="pd-guide-icon" aria-hidden="true">
                    <Lightbulb size={16} strokeWidth={2.2} />
                  </span>
                  <span>4 Tips para no perder el impulso</span>
                </h3>
                <ul>
                  <li>
                    <strong>1. Abrazá la gracia, no la perfección:</strong> Si un
                    día te atrasás, no te frustres. Seguí desde donde dejaste o
                    recuperá escuchando la Biblia en audio (recomendamos NVI
                    dramatizada).
                  </li>
                  <li>
                    <strong>
                      2. Cambiá el “tengo que” por el “voy a buscar”:
                    </strong>{" "}
                    Leé como quien busca un tesoro.
                  </li>
                  <li>
                    <strong>
                      3. Cuando el texto se vuelva árido, buscá el Agua:
                    </strong>{" "}
                    En leyes o genealogías, pedile al Padre que te muestre Sus
                    atributos.
                  </li>
                  <li>
                    <strong>4. Caminá acompañado:</strong> Compartí con alguien
                    del grupo aunque sea un solo versículo.
                  </li>
                </ul>
              </div>

              <div className="pd-guide-card">
                <h3 className="pd-guide-title">
                  <span className="pd-guide-icon" aria-hidden="true">
                    <Smartphone size={16} strokeWidth={2.2} />
                  </span>
                  <span>Cómo instalar como app (PWA)</span>
                </h3>

                {isInstalledPwa ? (
                  <div className="pd-pwa-installed">
                    <CheckCircle2 size={16} strokeWidth={2.4} aria-hidden="true" />
                    <span>Aplicación instalada en este dispositivo</span>
                  </div>
                ) : installPrompt ? (
                  <div className="pd-pwa-action">
                    <button
                      type="button"
                      className="pd-btn-primary"
                      onClick={handleInstallPwa}
                      disabled={installingPwa}
                    >
                      <Download size={17} strokeWidth={2.3} aria-hidden="true" />
                      <span>
                        {installingPwa
                          ? "Instalando..."
                          : "Instalar aplicación en este dispositivo"}
                      </span>
                    </button>
                  </div>
                ) : null}

                <div className="pd-pwa-steps">
                  <div className="pd-pwa-platform">
                    <div className="pd-pwa-platform-title">
                      <Smartphone size={14} strokeWidth={2.3} aria-hidden="true" />
                      <span>Android (Chrome)</span>
                    </div>
                    <ol>
                      <li>
                        Tocá el menú de los <strong>tres puntos</strong> (arriba a
                        la derecha).
                      </li>
                      <li>
                        Seleccioná <strong>“Instalar aplicación”</strong> o{" "}
                        <strong>“Agregar a la pantalla principal”</strong>.
                      </li>
                      <li>
                        Confirmá tocando <strong>“Instalar”</strong>.
                      </li>
                    </ol>
                  </div>

                  <div className="pd-pwa-platform">
                    <div className="pd-pwa-platform-title">
                      <Smartphone size={14} strokeWidth={2.3} aria-hidden="true" />
                      <span>iPhone / iPad (Safari)</span>
                    </div>
                    <ol>
                      <li>
                        Tocá el botón <strong>Compartir</strong> en la barra
                        inferior.
                      </li>
                      <li>
                        Elegí <strong>“Agregar a inicio”</strong>.
                      </li>
                      <li>
                        Confirmá con <strong>“Agregar”</strong> arriba a la
                        derecha.
                      </li>
                    </ol>
                  </div>

                  <div className="pd-pwa-platform">
                    <div className="pd-pwa-platform-title">
                      <Monitor size={14} strokeWidth={2.3} aria-hidden="true" />
                      <span>Computadora (Chrome / Edge)</span>
                    </div>
                    <p>
                      Hacé clic en el ícono de <strong>Instalar</strong> en el
                      extremo derecho de la barra de direcciones y confirmá.
                    </p>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* BOTTOM NAV */}
          <nav className="pd-bottom-nav" aria-label="Navegación principal">
            <button
              type="button"
              className={`pd-nav-btn ${activeTab === "inicio" ? "active" : ""}`}
              onClick={() => setActiveTab("inicio")}
            >
              <span className="pd-nav-icon" aria-hidden="true">
                <Home size={19} strokeWidth={2.2} />
              </span>
              <span>Inicio</span>
            </button>
            <button
              type="button"
              className={`pd-nav-btn ${activeTab === "calendario" ? "active" : ""}`}
              onClick={() => setActiveTab("calendario")}
            >
              <span className="pd-nav-icon" aria-hidden="true">
                <CalendarDays size={19} strokeWidth={2.2} />
              </span>
              <span>Calendario</span>
            </button>
            <button
              type="button"
              className={`pd-nav-btn ${activeTab === "hoy" ? "active" : ""}`}
              onClick={() => setActiveTab("hoy")}
            >
              <span className="pd-nav-icon" aria-hidden="true">
                <BookOpen size={19} strokeWidth={2.2} />
              </span>
              <span>Hoy</span>
            </button>
            <button
              type="button"
              className={`pd-nav-btn ${activeTab === "guia" ? "active" : ""}`}
              onClick={() => setActiveTab("guia")}
            >
              <span className="pd-nav-icon" aria-hidden="true">
                <Lightbulb size={19} strokeWidth={2.2} />
              </span>
              <span>Guía</span>
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
