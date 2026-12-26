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
  Lock,
  MessageSquareText,
  Monitor,
  Phone,
  Plus,
  Quote,
  RefreshCw,
  Share2,
  Smartphone,
  UserRound,
  X,
} from "lucide-react";
import {
  DAILY_VERSES,
  MONTHS_ES,
  PARSED_DAYS_PLAN,
  READINGS_PLAN,
  WEEKDAYS_ES,
  diffDaysIso,
  formatIsoDate,
  formatIsoToDisplayEs,
  getDateForCycleDay,
  getPlanCalendarMonths,
  getReadingIndexForCycleDay,
  getReadingIndexForDate,
  getTodayDayIndexForCycle,
  getTodayIsoArgentina,
  isCycleDayFuture,
  isDayCompleted,
  normalizeWhatsappDigits,
  type DevocionalCycleRecord,
  type DevocionalUserRecord,
} from "@/lib/plandevocional/readings";
import "./plan-devocional.css";

const STORAGE_DNI_KEY = "ccnv_plan_devocional_dni_v1";

type ActiveTab = "inicio" | "calendario" | "hoy" | "guia";
type AuthStep = "dni" | "register" | "complete_whatsapp";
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
  const todayIso = useMemo(() => getTodayIsoArgentina(), []);

  const [user, setUser] = useState<DevocionalUserRecord | null>(null);
  const [viewingCycleNum, setViewingCycleNum] = useState<number>(1);
  const [initializing, setInitializing] = useState(true);

  const [authStep, setAuthStep] = useState<AuthStep>("dni");
  const [dniInput, setDniInput] = useState("");
  const [nombreInput, setNombreInput] = useState("");
  const [apellidoInput, setApellidoInput] = useState("");
  const [whatsappInput, setWhatsappInput] = useState("");
  const [startDateInput, setStartDateInput] = useState(todayIso);
  const [pendingUserForWa, setPendingUserForWa] =
    useState<DevocionalUserRecord | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");

  const [activeTab, setActiveTab] = useState<ActiveTab>("inicio");
  const [activeDayIndex, setActiveDayIndex] = useState<number>(0);
  const [calMonthIdx, setCalMonthIdx] = useState<number>(0);
  const [calMode, setCalMode] = useState<CalMode>("grid");
  const [reflectionInput, setReflectionInput] = useState("");

  const [confirmNextCycle, setConfirmNextCycle] = useState(false);
  const [startingNextCycle, setStartingNextCycle] = useState(false);

  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalledPwa, setIsInstalledPwa] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);

  const [syncError, setSyncError] = useState("");
  const syncInFlightRef = useRef(false);
  const pendingPayloadRef = useRef<{
    dni: string;
    cycle: number;
    chaptersDone: Record<string, boolean>;
    notesList: Record<string, string[]>;
    didReadNow: boolean;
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
          cycle: payload.cycle,
          chaptersDone: payload.chaptersDone,
          notesList: payload.notesList,
          didReadNow: payload.didReadNow,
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
      cycle: number,
      chaptersDone: Record<string, boolean>,
      notesList: Record<string, string[]>,
      didReadNow: boolean
    ) => {
      pendingPayloadRef.current = {
        dni,
        cycle,
        chaptersDone,
        notesList,
        didReadNow,
      };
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
      const host = window.location.hostname.toLowerCase();
      const isDedicatedDomain =
        host === "plandevocional.com.ar" ||
        host === "www.plandevocional.com.ar";
      const swUrl = isDedicatedDomain ? "/sw.js" : "/plandevocional/sw.js";
      const swScope = isDedicatedDomain ? "/" : "/plandevocional";
      navigator.serviceWorker.register(swUrl, { scope: swScope }).catch(() => {});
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

  const applyLoggedInUser = useCallback(
    (u: DevocionalUserRecord) => {
      const curCycle =
        u.cycles.find((c) => c.cycle === u.currentCycle) ||
        u.cycles[u.cycles.length - 1];
      const dayIdx = getTodayDayIndexForCycle(curCycle.startDate, todayIso);
      const months = getPlanCalendarMonths(curCycle.startDate);
      const todayDate = getDateForCycleDay(curCycle.startDate, dayIdx);
      const foundMonthIdx = months.findIndex(
        (m) =>
          m.year === todayDate.getFullYear() && m.month === todayDate.getMonth()
      );
      setUser(u);
      setViewingCycleNum(curCycle.cycle);
      setActiveDayIndex(dayIdx);
      setCalMonthIdx(foundMonthIdx >= 0 ? foundMonthIdx : 0);
      setConfirmNextCycle(false);
    },
    [todayIso]
  );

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
            const loaded = data.user as DevocionalUserRecord;
            setDniInput(clean);
            if (!loaded.whatsapp) {
              setPendingUserForWa(loaded);
              setAuthStep("complete_whatsapp");
            } else {
              applyLoggedInUser(loaded);
            }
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
  }, [applyLoggedInUser]);

  const viewingCycle: DevocionalCycleRecord | null = useMemo(() => {
    if (!user) return null;
    return (
      user.cycles.find((c) => c.cycle === viewingCycleNum) ||
      user.cycles.find((c) => c.cycle === user.currentCycle) ||
      user.cycles[user.cycles.length - 1] ||
      null
    );
  }, [user, viewingCycleNum]);

  const chaptersDone = useMemo(
    () => viewingCycle?.chaptersDone ?? {},
    [viewingCycle]
  );
  const notesList = useMemo(
    () => viewingCycle?.notesList ?? {},
    [viewingCycle]
  );
  const cycleStartDate = viewingCycle?.startDate || todayIso;
  const cycleEndDate = useMemo(
    () => formatIsoDate(getDateForCycleDay(cycleStartDate, 364)),
    [cycleStartDate]
  );
  const todayDayIndex = useMemo(
    () => getTodayDayIndexForCycle(cycleStartDate, todayIso),
    [cycleStartDate, todayIso]
  );
  const calendarMonths = useMemo(
    () => getPlanCalendarMonths(cycleStartDate),
    [cycleStartDate]
  );
  const safeCalMonthIdx = Math.max(
    0,
    Math.min(calendarMonths.length - 1, calMonthIdx)
  );
  const activeCalMonth = calendarMonths[safeCalMonthIdx] || {
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
  };

  const completedDays = useMemo(() => {
    const list: number[] = [];
    for (let i = 0; i < 365; i++) {
      if (isDayCompleted(i, chaptersDone, cycleStartDate)) {
        list.push(i);
      }
    }
    return list;
  }, [chaptersDone, cycleStartDate]);

  const completedPct = Math.round((completedDays.length / 365) * 100);
  const canOfferNextCycle = Boolean(
    user &&
      viewingCycle &&
      viewingCycle.cycle === user.currentCycle &&
      (completedDays.length >= 365 || todayIso > cycleEndDate)
  );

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
        const loaded = data.user as DevocionalUserRecord;
        if (typeof window !== "undefined") {
          window.localStorage.setItem(STORAGE_DNI_KEY, loaded.dni);
        }
        if (!loaded.whatsapp) {
          setPendingUserForWa(loaded);
          setDniInput(loaded.dni);
          setAuthStep("complete_whatsapp");
        } else {
          applyLoggedInUser(loaded);
          setActiveTab("inicio");
        }
      } else {
        setDniInput(clean);
        setStartDateInput(todayIso);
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
    const whatsapp = normalizeWhatsappDigits(whatsappInput);

    if (clean.length < 6 || clean.length > 10) {
      setAuthError("Ingresá un número de DNI válido (6 a 10 dígitos).");
      return;
    }
    if (!nombre || !apellido) {
      setAuthError("Completá tu Nombre y Apellido para registrarte.");
      return;
    }
    if (whatsapp.length < 8 || whatsapp.length > 15) {
      setAuthError(
        "Ingresá tu WhatsApp con código de área (sin 0 ni 15, ej: 3584123456)."
      );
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
          whatsapp,
          startDate: startDateInput || todayIso,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.user) {
        setAuthError(data?.message || "No se pudo completar el registro.");
        return;
      }

      const created = data.user as DevocionalUserRecord;
      applyLoggedInUser(created);
      setActiveTab("inicio");
      setAuthStep("dni");
      setNombreInput("");
      setApellidoInput("");
      setWhatsappInput("");
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_DNI_KEY, created.dni);
      }
    } catch {
      setAuthError("Error de conexión al registrar tus datos.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleCompleteWhatsapp(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingUserForWa) return;
    const whatsapp = normalizeWhatsappDigits(whatsappInput);
    if (whatsapp.length < 8 || whatsapp.length > 15) {
      setAuthError(
        "Ingresá tu WhatsApp con código de área (sin 0 ni 15, ej: 3584123456)."
      );
      return;
    }

    setAuthLoading(true);
    setAuthError("");
    try {
      const res = await fetch("/api/plandevocional", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_whatsapp",
          dni: pendingUserForWa.dni,
          whatsapp,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.user) {
        setAuthError(data?.message || "No se pudo guardar tu WhatsApp.");
        return;
      }
      applyLoggedInUser(data.user as DevocionalUserRecord);
      setPendingUserForWa(null);
      setWhatsappInput("");
      setAuthStep("dni");
      setActiveTab("inicio");
    } catch {
      setAuthError("Error de conexión al guardar tu WhatsApp.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleStartNextCycle() {
    if (!user) return;
    setStartingNextCycle(true);
    setSyncError("");
    try {
      const res = await fetch("/api/plandevocional", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start_next_cycle",
          dni: user.dni,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.user) {
        setSyncError(data?.message || "No se pudo iniciar el siguiente año.");
        return;
      }
      applyLoggedInUser(data.user as DevocionalUserRecord);
      setConfirmNextCycle(false);
    } catch {
      setSyncError("Error de conexión al iniciar el siguiente año.");
    } finally {
      setStartingNextCycle(false);
    }
  }

  function handleChangeDni() {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(STORAGE_DNI_KEY);
    }
    setUser(null);
    setPendingUserForWa(null);
    setDniInput("");
    setNombreInput("");
    setApellidoInput("");
    setWhatsappInput("");
    setAuthStep("dni");
    setAuthError("");
    setSyncError("");
    setActiveTab("inicio");
  }

  function handleSwitchViewingCycle(nextCycleNum: number) {
    if (!user) return;
    const found = user.cycles.find((c) => c.cycle === nextCycleNum);
    if (!found) return;
    setViewingCycleNum(found.cycle);
    const dayIdx = getTodayDayIndexForCycle(found.startDate, todayIso);
    const months = getPlanCalendarMonths(found.startDate);
    const dObj = getDateForCycleDay(found.startDate, dayIdx);
    const mIdx = months.findIndex(
      (m) => m.year === dObj.getFullYear() && m.month === dObj.getMonth()
    );
    setActiveDayIndex(dayIdx);
    setCalMonthIdx(mIdx >= 0 ? mIdx : 0);
    setConfirmNextCycle(false);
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

  function updateViewingCycleState(
    nextChapters: Record<string, boolean>,
    nextNotes: Record<string, string[]>,
    didReadNow: boolean
  ) {
    if (!user || !viewingCycle) return;
    const targetNum = viewingCycle.cycle;
    const nextCycles = user.cycles.map((c) =>
      c.cycle === targetNum
        ? { ...c, chaptersDone: nextChapters, notesList: nextNotes }
        : c
    );
    const nextUser: DevocionalUserRecord = {
      ...user,
      cycles: nextCycles,
      chaptersDone:
        targetNum === user.currentCycle ? nextChapters : user.chaptersDone,
      notesList: targetNum === user.currentCycle ? nextNotes : user.notesList,
    };
    setUser(nextUser);
    queueSync(user.dni, targetNum, nextChapters, nextNotes, didReadNow);
  }

  function toggleChapter(dayIdx: number, chapIdx: number) {
    if (!user || !viewingCycle) return;
    if (isCycleDayFuture(cycleStartDate, dayIdx, todayIso)) return;
    const key = `${dayIdx}_${chapIdx}`;
    const nextChaptersDone: Record<string, boolean> = { ...chaptersDone };
    let markedRead = false;
    if (nextChaptersDone[key]) {
      delete nextChaptersDone[key];
    } else {
      nextChaptersDone[key] = true;
      markedRead = true;
    }
    updateViewingCycleState(nextChaptersDone, notesList, markedRead);
  }

  function handleAddReflection() {
    if (!user || !viewingCycle) return;
    if (isCycleDayFuture(cycleStartDate, activeDayIndex, todayIso)) return;
    const txt = reflectionInput.trim();
    if (!txt) return;
    const dayKey = String(activeDayIndex);
    const currentNotes = notesList[dayKey] || [];
    const nextNotesList: Record<string, string[]> = {
      ...notesList,
      [dayKey]: [...currentNotes, txt],
    };
    setReflectionInput("");
    updateViewingCycleState(chaptersDone, nextNotesList, true);
  }

  function handleDeleteReflection(nIdx: number) {
    if (!user || !viewingCycle) return;
    const dayKey = String(activeDayIndex);
    const currentNotes = [...(notesList[dayKey] || [])];
    currentNotes.splice(nIdx, 1);
    const nextNotesList: Record<string, string[]> = { ...notesList };
    if (currentNotes.length > 0) {
      nextNotesList[dayKey] = currentNotes;
    } else {
      delete nextNotesList[dayKey];
    }
    updateViewingCycleState(chaptersDone, nextNotesList, false);
  }

  function handleShareWhatsApp() {
    const inputTxt = reflectionInput.trim();
    const savedNotes = notesList[String(activeDayIndex)] || [];
    const readingIdx = getReadingIndexForCycleDay(
      cycleStartDate,
      activeDayIndex
    );
    const reading = READINGS_PLAN[readingIdx];
    const finalNote =
      inputTxt ||
      (savedNotes.length > 0 ? savedNotes[savedNotes.length - 1] : "");
    const cycleLabel =
      viewingCycle && viewingCycle.cycle > 1
        ? ` · Año ${viewingCycle.cycle}`
        : "";

    const msg = finalNote
      ? `*Plan Devocional${cycleLabel} • Día ${activeDayIndex + 1}* (${reading})\n\n*Mi reflexión:* ${finalNote}`
      : `*Plan Devocional${cycleLabel} • Día ${activeDayIndex + 1}* (${reading})\n\n¡Lectura de hoy completada!`;
    const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  // Active Day Computed Data
  const activeDate = getDateForCycleDay(cycleStartDate, activeDayIndex);
  const activeReadingIdx = getReadingIndexForCycleDay(
    cycleStartDate,
    activeDayIndex
  );
  const isActiveDayFuture = isCycleDayFuture(
    cycleStartDate,
    activeDayIndex,
    todayIso
  );
  const activeChapters = PARSED_DAYS_PLAN[activeReadingIdx] || [];
  const activeFirstBook = activeChapters[0]
    ? activeChapters[0].replace(/\s+\d+$/, "")
    : "";
  const activeVerse = DAILY_VERSES[activeReadingIdx % DAILY_VERSES.length];
  const activeDoneCount = activeChapters.reduce(
    (acc, _, idx) => acc + (chaptersDone[`${activeDayIndex}_${idx}`] ? 1 : 0),
    0
  );
  const activeChapPct =
    activeChapters.length > 0
      ? Math.round((activeDoneCount / activeChapters.length) * 100)
      : 0;
  const activeDayNotes = notesList[String(activeDayIndex)] || [];

  // Calendar Computed Data for activeCalMonth
  const calData = useMemo(() => {
    const firstDay = new Date(activeCalMonth.year, activeCalMonth.month, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(
      activeCalMonth.year,
      activeCalMonth.month + 1,
      0
    ).getDate();
    const days: Array<{
      dayNum: number;
      dateObj: Date;
      dayIdx: number | null;
      readingIdx: number;
      isFuture: boolean;
      isToday: boolean;
    }> = [];
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const dateObj = new Date(
        activeCalMonth.year,
        activeCalMonth.month,
        dayNum
      );
      const iso = formatIsoDate(dateObj);
      const diff = diffDaysIso(cycleStartDate, iso);
      days.push({
        dayNum,
        dateObj,
        dayIdx: diff >= 0 && diff < 365 ? diff : null,
        readingIdx: getReadingIndexForDate(dateObj),
        isFuture: iso > todayIso,
        isToday: iso === todayIso,
      });
    }
    return { startWeekday, days };
  }, [activeCalMonth.year, activeCalMonth.month, cycleStartDate, todayIso]);

  const footerBrand = (
    <footer className="pd-powered-footer">
      <a
        href="https://www.minisistema.com.ar"
        target="_blank"
        rel="noopener noreferrer"
        className="pd-powered-link"
      >
        <span>Desarrollado por</span>
        <span className="pd-powered-badge">
          <img
            src="/brand/header-isologotipo.png"
            alt="MiniSistema — Sistemas a Medida"
            className="pd-powered-logo"
          />
        </span>
      </a>
    </footer>
  );

  return (
    <div className="pd-root">
      <header className="pd-header">
        <div className="pd-header-brand">
          <div className="pd-header-logo" aria-hidden="true">
            <img src="/brand/isotipo-nav.png" alt="" />
          </div>
          <div>
            <span className="pd-header-title">Plan Devocional</span>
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
          {footerBrand}
        </main>
      ) : !user ? (
        <main className="pd-view">
          <div className="pd-hero-card">
            <div className="pd-hero-kicker">CENTRO CRISTIANO NUEVA VIDA</div>
            <h1 className="pd-hero-title">
              Plan Devocional<span>365 Días</span>
            </h1>
            <p className="pd-hero-desc" style={{ marginBottom: 0 }}>
              Una aventura continua a través de la Palabra de Dios, comenzando
              el día que elijas.
            </p>
          </div>

          <div className="pd-auth-card">
            <h2 className="pd-auth-title">
              <UserRound size={18} strokeWidth={2.2} aria-hidden="true" />
              <span>
                {authStep === "dni"
                  ? "Ingresá con tu DNI"
                  : authStep === "complete_whatsapp"
                    ? "Completá tu WhatsApp"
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
            ) : authStep === "complete_whatsapp" && pendingUserForWa ? (
              <form onSubmit={handleCompleteWhatsapp}>
                <div className="pd-alert-info">
                  Hola {pendingUserForWa.nombre} {pendingUserForWa.apellido}.
                  Agregá tu WhatsApp para mantener tu perfil completo.
                </div>

                <div className="pd-form-group">
                  <label htmlFor="pd-wa-complete" className="pd-form-label">
                    WhatsApp (con código de área, sin 0 ni 15)
                  </label>
                  <input
                    id="pd-wa-complete"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel"
                    className="pd-input"
                    placeholder="Ej: 3584123456"
                    value={whatsappInput}
                    onChange={(e) => {
                      setWhatsappInput(
                        e.target.value.replace(/[^0-9+\s-]/g, "").slice(0, 20)
                      );
                      setAuthError("");
                    }}
                    required
                  />
                </div>

                <div className="pd-two-col" style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="pd-btn-outline"
                    disabled={authLoading}
                    onClick={() => {
                      setPendingUserForWa(null);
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
                    {authLoading ? "Guardando..." : "Guardar y entrar"}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleRegister}>
                <div className="pd-alert-info">
                  DNI {formatDniDisplay(dniInput)} nuevo. Completá tus datos
                  para comenzar tu plan.
                </div>

                <div className="pd-form-group">
                  <label htmlFor="pd-dni-readonly" className="pd-form-label">
                    Número de DNI *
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
                      Nombre *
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
                      Apellido *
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

                <div className="pd-two-col">
                  <div className="pd-form-group">
                    <label htmlFor="pd-wa-input" className="pd-form-label">
                      WhatsApp *
                    </label>
                    <input
                      id="pd-wa-input"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel"
                      className="pd-input"
                      placeholder="Ej: 3584123456"
                      value={whatsappInput}
                      onChange={(e) => {
                        setWhatsappInput(
                          e.target.value.replace(/[^0-9+\s-]/g, "").slice(0, 20)
                        );
                        setAuthError("");
                      }}
                      required
                    />
                  </div>
                  <div className="pd-form-group">
                    <label htmlFor="pd-start-input" className="pd-form-label">
                      Fecha de inicio
                    </label>
                    <input
                      id="pd-start-input"
                      type="date"
                      className="pd-input"
                      value={startDateInput}
                      onChange={(e) => setStartDateInput(e.target.value)}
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

          {footerBrand}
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
          {activeTab === "inicio" && viewingCycle && (
            <main className="pd-view">
              <div className="pd-hero-card">
                <div className="pd-hero-kicker">
                  {user.nombre} {user.apellido} · DNI {formatDniDisplay(user.dni)}
                </div>
                <h1 className="pd-hero-title">
                  Plan Devocional
                  <span>Año {viewingCycle.cycle}</span>
                </h1>
                <p className="pd-hero-desc">
                  Del {formatIsoToDisplayEs(cycleStartDate)} al{" "}
                  {formatIsoToDisplayEs(cycleEndDate)}
                </p>
                <div className="pd-hero-actions">
                  <button
                    type="button"
                    className="pd-btn-primary"
                    onClick={openTodayView}
                  >
                    <BookOpen size={18} strokeWidth={2.2} aria-hidden="true" />
                    <span>Lectura de hoy (Día {todayDayIndex + 1})</span>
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

              {user.cycles.length > 1 && (
                <div className="pd-stat-card">
                  <div className="pd-stat-row" style={{ marginBottom: 8 }}>
                    <span className="pd-stat-label">
                      <RefreshCw size={15} strokeWidth={2.2} aria-hidden="true" />
                      <span>Ciclos de lectura</span>
                    </span>
                  </div>
                  <div className="pd-cycle-tabs">
                    {user.cycles.map((c) => (
                      <button
                        key={c.cycle}
                        type="button"
                        className={`pd-cycle-pill ${
                          c.cycle === viewingCycle.cycle ? "active" : ""
                        }`}
                        onClick={() => handleSwitchViewingCycle(c.cycle)}
                      >
                        Año {c.cycle}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="pd-stat-card">
                <div className="pd-stat-row">
                  <span className="pd-stat-label">
                    <BookMarked size={16} strokeWidth={2.2} aria-hidden="true" />
                    <span>Tu progreso (Año {viewingCycle.cycle})</span>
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

              {(canOfferNextCycle || completedDays.length >= 365) && (
                <div className="pd-stat-card">
                  <div className="pd-stat-row" style={{ marginBottom: 8 }}>
                    <span className="pd-stat-label">
                      <RefreshCw size={16} strokeWidth={2.2} aria-hidden="true" />
                      <span>Continuar con el Año {user.currentCycle + 1}</span>
                    </span>
                  </div>
                  {!confirmNextCycle ? (
                    <button
                      type="button"
                      className="pd-btn-primary"
                      onClick={() => setConfirmNextCycle(true)}
                    >
                      <RefreshCw size={16} strokeWidth={2.2} aria-hidden="true" />
                      <span>Comenzar Año {user.currentCycle + 1}</span>
                    </button>
                  ) : (
                    <div className="pd-two-col">
                      <button
                        type="button"
                        className="pd-btn-outline"
                        disabled={startingNextCycle}
                        onClick={() => setConfirmNextCycle(false)}
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        className="pd-btn-primary"
                        disabled={startingNextCycle}
                        onClick={handleStartNextCycle}
                      >
                        {startingNextCycle
                          ? "Iniciando..."
                          : `Confirmar Año ${user.currentCycle + 1}`}
                      </button>
                    </div>
                  )}
                </div>
              )}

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
                    Todavía no registrás días cumplidos en este ciclo.
                  </p>
                ) : (
                  <div className="pd-completed-list">
                    {completedDays.map((dIdx) => {
                      const dObj = getDateForCycleDay(cycleStartDate, dIdx);
                      const rIdx = getReadingIndexForCycleDay(
                        cycleStartDate,
                        dIdx
                      );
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
                              {dObj.getDate()} de {MONTHS_ES[dObj.getMonth()]}{" "}
                              {dObj.getFullYear()}
                            </div>
                            <div className="pd-list-reading">
                              {READINGS_PLAN[rIdx]}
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

              {user.whatsapp && (
                <div className="pd-stat-card" style={{ padding: "12px 16px" }}>
                  <div
                    className="pd-stat-row"
                    style={{ marginBottom: 0, fontSize: 13 }}
                  >
                    <span className="pd-stat-label">
                      <Phone size={14} strokeWidth={2.2} aria-hidden="true" />
                      <span>WhatsApp registrado</span>
                    </span>
                    <span style={{ color: "var(--text-muted)" }}>
                      {user.whatsapp}
                    </span>
                  </div>
                </div>
              )}

              <div className="pd-verse-card">
                <strong>Nuestro propósito • Hechos 2:42</strong>
                “Y perseveraban en la doctrina de los apóstoles, en la comunión
                unos con otros, en el partimiento del pan y en las oraciones.”
              </div>
            </main>
          )}

          {/* VIEW 2: CALENDARIO */}
          {activeTab === "calendario" && (
            <section className="pd-view pd-view-cal">
              <div className="pd-cal-controls">
                <div className="pd-month-nav">
                  <button
                    type="button"
                    className="pd-icon-btn"
                    onClick={() =>
                      setCalMonthIdx((i) => Math.max(0, i - 1))
                    }
                    disabled={safeCalMonthIdx <= 0}
                    aria-label="Mes anterior"
                  >
                    <ChevronLeft size={19} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                  <div className="pd-month-label">
                    {MONTHS_ES[activeCalMonth.month]} {activeCalMonth.year}
                  </div>
                  <button
                    type="button"
                    className="pd-icon-btn"
                    onClick={() =>
                      setCalMonthIdx((i) =>
                        Math.min(calendarMonths.length - 1, i + 1)
                      )
                    }
                    disabled={safeCalMonthIdx >= calendarMonths.length - 1}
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
                    {calData.days.map(
                      ({ dayNum, dayIdx, readingIdx, isFuture, isToday }) => {
                        const readingLabel = READINGS_PLAN[readingIdx];
                        if (dayIdx === null) {
                          return (
                            <div
                              key={`out-${dayNum}`}
                              className="pd-day-tile outside"
                            >
                              <div className="pd-day-tile-top">
                                <span>{dayNum}</span>
                              </div>
                              <span className="pd-day-tile-reading">
                                {readingLabel}
                              </span>
                            </div>
                          );
                        }
                        const done = isDayCompleted(
                          dayIdx,
                          chaptersDone,
                          cycleStartDate
                        );
                        const cls = [
                          "pd-day-tile",
                          isToday ? "today" : "",
                          done ? "completed" : "",
                          isFuture ? "locked" : "",
                        ]
                          .filter(Boolean)
                          .join(" ");
                        return (
                          <button
                            key={dayIdx}
                            type="button"
                            className={cls}
                            onClick={() => openSpecificDay(dayIdx)}
                            title={
                              isFuture
                                ? `${readingLabel} (Bloqueado hasta esta fecha)`
                                : readingLabel
                            }
                          >
                            <div className="pd-day-tile-top">
                              <span>{dayNum}</span>
                              {isFuture ? (
                                <span
                                  className="pd-lock-mark"
                                  aria-hidden="true"
                                >
                                  <Lock size={11} strokeWidth={2.3} />
                                </span>
                              ) : done ? (
                                <span
                                  className="pd-check-mark"
                                  aria-hidden="true"
                                >
                                  <Check size={11} strokeWidth={3} />
                                </span>
                              ) : null}
                            </div>
                            <span className="pd-day-tile-reading">
                              {readingLabel}
                            </span>
                          </button>
                        );
                      }
                    )}
                  </div>
                  <div className="pd-legend-row">
                    <div className="pd-legend-item">
                      <span className="pd-dot-done" /> Completado
                    </div>
                    <div className="pd-legend-item">
                      <Lock size={12} strokeWidth={2.2} aria-hidden="true" />{" "}
                      Bloqueado
                    </div>
                    <div className="pd-legend-item">
                      <span className="pd-dot-today" /> Hoy
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  {calData.days
                    .filter((d) => d.dayIdx !== null)
                    .map(({ dayNum, dateObj, dayIdx, readingIdx, isFuture }) => {
                      const safeIdx = dayIdx as number;
                      const done = isDayCompleted(
                        safeIdx,
                        chaptersDone,
                        cycleStartDate
                      );
                      return (
                        <button
                          key={safeIdx}
                          type="button"
                          className={`pd-list-item ${
                            done
                              ? "completed strike-done"
                              : isFuture
                                ? "locked"
                                : ""
                          }`}
                          onClick={() => openSpecificDay(safeIdx)}
                        >
                          <div>
                            <div className="pd-list-date">
                              {WEEKDAYS_ES[dateObj.getDay()]} {dayNum} de{" "}
                              {MONTHS_ES[activeCalMonth.month]}{" "}
                              {activeCalMonth.year} • Día {safeIdx + 1}
                            </div>
                            <div className="pd-list-reading">
                              {READINGS_PLAN[readingIdx]}
                            </div>
                          </div>
                          <div className="pd-checkbox-circle">
                            {isFuture ? (
                              <Lock
                                size={13}
                                strokeWidth={2.4}
                                aria-hidden="true"
                              />
                            ) : done ? (
                              <Check
                                size={15}
                                strokeWidth={2.8}
                                aria-hidden="true"
                              />
                            ) : null}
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
                  disabled={activeDayIndex <= 0}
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
                    {MONTHS_ES[activeDate.getMonth()]} de{" "}
                    {activeDate.getFullYear()}
                  </span>
                </div>
                <button
                  type="button"
                  className="pd-icon-btn"
                  onClick={() => changeActiveDay(1)}
                  disabled={activeDayIndex >= 364}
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
                    {isActiveDayFuture
                      ? "Bloqueado"
                      : `${activeDoneCount} de ${activeChapters.length} leídos`}
                  </span>
                </div>
                {isActiveDayFuture && (
                  <div className="pd-locked-notice">
                    <Lock size={14} strokeWidth={2.3} aria-hidden="true" />
                    <span>
                      Lectura disponible el{" "}
                      {formatIsoToDisplayEs(formatIsoDate(activeDate))}. Podés
                      consultarla, pero no adelantarla.
                    </span>
                  </div>
                )}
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
                    const isDone = !isActiveDayFuture && !!chaptersDone[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={isActiveDayFuture}
                        className={`pd-chapter-row ${
                          isActiveDayFuture
                            ? "locked"
                            : isDone
                              ? "done"
                              : ""
                        }`}
                        onClick={() => toggleChapter(activeDayIndex, cIdx)}
                      >
                        <div className="pd-chap-checkbox">
                          {isActiveDayFuture ? (
                            <Lock size={13} strokeWidth={2.4} aria-hidden="true" />
                          ) : isDone ? (
                            <Check size={14} strokeWidth={3} aria-hidden="true" />
                          ) : null}
                        </div>
                        <div className="pd-chap-info">
                          <span className="pd-chap-name">{chapTitle}</span>
                          <span className="pd-chap-status">
                            {isActiveDayFuture
                              ? "Bloqueado"
                              : isDone
                                ? "Leído"
                                : "Pendiente"}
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
                  placeholder={
                    isActiveDayFuture
                      ? "Las reflexiones se habilitan cuando llegue esta fecha."
                      : "Escribí acá una frase que te impactó, una verdad o una oración para recordar hoy..."
                  }
                  value={reflectionInput}
                  disabled={isActiveDayFuture}
                  onChange={(e) => setReflectionInput(e.target.value)}
                />
                <div className="pd-reflection-actions">
                  <button
                    type="button"
                    className="pd-btn-save-note"
                    disabled={isActiveDayFuture}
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
                    <CheckCircle2
                      size={16}
                      strokeWidth={2.4}
                      aria-hidden="true"
                    />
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
                      <Download
                        size={17}
                        strokeWidth={2.3}
                        aria-hidden="true"
                      />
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
                      <Smartphone
                        size={14}
                        strokeWidth={2.3}
                        aria-hidden="true"
                      />
                      <span>Android (Chrome)</span>
                    </div>
                    <ol>
                      <li>
                        Tocá el menú de los <strong>tres puntos</strong> (arriba
                        a la derecha).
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
                      <Smartphone
                        size={14}
                        strokeWidth={2.3}
                        aria-hidden="true"
                      />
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
                      <Monitor
                        size={14}
                        strokeWidth={2.3}
                        aria-hidden="true"
                      />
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
            <div className="pd-bottom-nav-inner">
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
                className={`pd-nav-btn ${
                  activeTab === "calendario" ? "active" : ""
                }`}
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
              <a
                href="https://www.minisistema.com.ar"
                target="_blank"
                rel="noopener noreferrer"
                className="pd-nav-powered"
                title="Desarrollado por MiniSistema"
              >
                <span className="pd-nav-powered-label">Desarrollado por</span>
                <span className="pd-nav-powered-badge">
                  <img
                    src="/brand/header-isologotipo.png"
                    alt="MiniSistema — Sistemas a Medida"
                    className="pd-nav-powered-logo"
                  />
                </span>
              </a>
            </div>
          </nav>
        </>
      )}
    </div>
  );
}
