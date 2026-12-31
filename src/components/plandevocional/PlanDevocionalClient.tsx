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
  Copy,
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
  Share2,
  Smartphone,
  UserRound,
  X,
} from "lucide-react";
import {
  DAILY_VERSES,
  MONTHS_ES,
  PARSED_DAYS_PLAN,
  PLAN_LAUNCH_DATE_ISO,
  READINGS_PLAN,
  WEEKDAYS_ES,
  formatIsoDate,
  formatIsoToDisplayEs,
  getCompletedIsoDates,
  getCurrentCycleNumber,
  getCycleDateRange,
  getEffectiveStartDateIso,
  getPersonalPlanDayInfo,
  getReadingIndexForDate,
  getReadingIndexForIsoDate,
  getReadingIndexForUserDate,
  getReadingLabelForUserDate,
  getTodayIsoArgentina,
  isIsoDateCompleted,
  isoToDateObj,
  normalizeWhatsappDigits,
  parseIsoDateParts,
  shiftIsoDate,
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
  const defaultStartIso = useMemo(
    () => (todayIso < PLAN_LAUNCH_DATE_ISO ? PLAN_LAUNCH_DATE_ISO : todayIso),
    [todayIso]
  );
  const initialCalParts = useMemo(
    () => parseIsoDateParts(defaultStartIso),
    [defaultStartIso]
  );

  const [user, setUser] = useState<DevocionalUserRecord | null>(null);
  const [initializing, setInitializing] = useState(true);

  const [authStep, setAuthStep] = useState<AuthStep>("dni");
  const [dniInput, setDniInput] = useState("");
  const [nombreInput, setNombreInput] = useState("");
  const [apellidoInput, setApellidoInput] = useState("");
  const [whatsappInput, setWhatsappInput] = useState("");
  const [startDateInput, setStartDateInput] = useState(defaultStartIso);
  const [pendingUserForWa, setPendingUserForWa] =
    useState<DevocionalUserRecord | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");

  const [activeTab, setActiveTab] = useState<ActiveTab>("inicio");
  const [activeDateIso, setActiveDateIso] = useState<string>(defaultStartIso);
  const [calYear, setCalYear] = useState<number>(initialCalParts.year);
  const [calMonth, setCalMonth] = useState<number>(initialCalParts.month);
  const [calMode, setCalMode] = useState<CalMode>("grid");
  const [reflectionInput, setReflectionInput] = useState("");

  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalledPwa, setIsInstalledPwa] = useState(false);
  const [installingPwa, setInstallingPwa] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const [syncError, setSyncError] = useState("");
  const syncInFlightRef = useRef(false);
  const pendingPayloadRef = useRef<{
    dni: string;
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
      chaptersDone: Record<string, boolean>,
      notesList: Record<string, string[]>,
      didReadNow: boolean
    ) => {
      pendingPayloadRef.current = {
        dni,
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
      const effStart = getEffectiveStartDateIso(
        u.chaptersDone || {},
        todayIso,
        u.startDate
      );
      const focusIso = todayIso < effStart ? effStart : todayIso;
      const focusParts = parseIsoDateParts(focusIso);
      setUser(u);
      setActiveDateIso(focusIso);
      setCalYear(focusParts.year);
      setCalMonth(focusParts.month);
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

  const chaptersDone = useMemo(() => user?.chaptersDone ?? {}, [user]);
  const notesList = useMemo(() => user?.notesList ?? {}, [user]);
  const effectiveStartDate = useMemo(
    () => getEffectiveStartDateIso(chaptersDone, todayIso, user?.startDate),
    [chaptersDone, todayIso, user?.startDate]
  );
  const currentCycle = useMemo(
    () => getCurrentCycleNumber(effectiveStartDate, todayIso),
    [effectiveStartDate, todayIso]
  );
  const currentCycleRange = useMemo(
    () => getCycleDateRange(effectiveStartDate, currentCycle),
    [effectiveStartDate, currentCycle]
  );

  const completedDatesInCycle = useMemo(
    () =>
      getCompletedIsoDates(
        chaptersDone,
        currentCycleRange.startIso,
        currentCycleRange.endIso,
        effectiveStartDate
      ),
    [chaptersDone, currentCycleRange.startIso, currentCycleRange.endIso, effectiveStartDate]
  );

  const allCompletedDatesDesc = useMemo(
    () =>
      getCompletedIsoDates(
        chaptersDone,
        undefined,
        undefined,
        effectiveStartDate
      ).reverse(),
    [chaptersDone, effectiveStartDate]
  );

  const completedPct = Math.round((completedDatesInCycle.length / 365) * 100);
  const focusTodayIso = useMemo(
    () => (todayIso < effectiveStartDate ? effectiveStartDate : todayIso),
    [todayIso, effectiveStartDate]
  );
  const focusTodayParts = useMemo(
    () => parseIsoDateParts(focusTodayIso),
    [focusTodayIso]
  );
  const todayReadingIdx = useMemo(
    () => getReadingIndexForUserDate(effectiveStartDate, focusTodayIso),
    [effectiveStartDate, focusTodayIso]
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
        setStartDateInput(defaultStartIso);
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
    const nombre = nombreInput.trim().toLocaleUpperCase("es-AR");
    const apellido = apellidoInput.trim().toLocaleUpperCase("es-AR");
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
          startDate: startDateInput || defaultStartIso,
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

  function openTodayView() {
    setActiveDateIso(focusTodayIso);
    setActiveTab("hoy");
  }

  function openSpecificDate(dateIso: string) {
    if (dateIso < effectiveStartDate) return;
    setActiveDateIso(dateIso);
    setActiveTab("hoy");
  }

  function changeActiveDate(deltaDays: number) {
    setActiveDateIso((prev) => {
      const next = shiftIsoDate(prev, deltaDays);
      return next < effectiveStartDate ? effectiveStartDate : next;
    });
  }

  function changeCalMonth(deltaMonths: number) {
    const next = new Date(calYear, calMonth + deltaMonths, 1);
    setCalYear(next.getFullYear());
    setCalMonth(next.getMonth());
  }

  function jumpCalToToday() {
    setCalYear(focusTodayParts.year);
    setCalMonth(focusTodayParts.month);
  }

  function updateUserProgress(
    nextChapters: Record<string, boolean>,
    nextNotes: Record<string, string[]>,
    didReadNow: boolean
  ) {
    if (!user) return;
    const nextStartDate = getEffectiveStartDateIso(
      nextChapters,
      todayIso,
      user.startDate
    );
    const nextUser: DevocionalUserRecord = {
      ...user,
      startDate: nextStartDate,
      chaptersDone: nextChapters,
      notesList: nextNotes,
    };
    setUser(nextUser);
    queueSync(user.dni, nextChapters, nextNotes, didReadNow);
  }

  function toggleChapter(dateIso: string, chapIdx: number) {
    if (!user) return;
    if (dateIso < effectiveStartDate || dateIso > todayIso) return;
    if (getReadingIndexForUserDate(effectiveStartDate, dateIso) === null) return;
    const key = `${dateIso}_${chapIdx}`;
    const nextChaptersDone: Record<string, boolean> = { ...chaptersDone };
    let markedRead = false;
    if (nextChaptersDone[key]) {
      delete nextChaptersDone[key];
    } else {
      nextChaptersDone[key] = true;
      markedRead = true;
    }
    updateUserProgress(nextChaptersDone, notesList, markedRead);
  }

  function handleAddReflection() {
    if (!user) return;
    if (activeDateIso > todayIso) return;
    const txt = reflectionInput.trim();
    if (!txt) return;
    const currentNotes = notesList[activeDateIso] || [];
    const nextNotesList: Record<string, string[]> = {
      ...notesList,
      [activeDateIso]: [...currentNotes, txt],
    };
    setReflectionInput("");
    updateUserProgress(chaptersDone, nextNotesList, true);
  }

  function handleDeleteReflection(nIdx: number) {
    if (!user) return;
    const currentNotes = [...(notesList[activeDateIso] || [])];
    currentNotes.splice(nIdx, 1);
    const nextNotesList: Record<string, string[]> = { ...notesList };
    if (currentNotes.length > 0) {
      nextNotesList[activeDateIso] = currentNotes;
    } else {
      delete nextNotesList[activeDateIso];
    }
    updateUserProgress(chaptersDone, nextNotesList, false);
  }

  function handleShareWhatsApp() {
    const inputTxt = reflectionInput.trim();
    const savedNotes = notesList[activeDateIso] || [];
    const readingIdx = getReadingIndexForUserDate(
      effectiveStartDate,
      activeDateIso
    );
    const personalDay = getPersonalPlanDayInfo(effectiveStartDate, activeDateIso);
    const reading =
      readingIdx !== null ? READINGS_PLAN[readingIdx] : "Día de repaso";
    const dayLabel = personalDay
      ? `Día ${personalDay.dayInCycle}`
      : formatIsoToDisplayEs(activeDateIso);
    const finalNote =
      inputTxt ||
      (savedNotes.length > 0 ? savedNotes[savedNotes.length - 1] : "");

    const msg = finalNote
      ? `*Plan Devocional • ${dayLabel}* (${reading})\n\n*Mi reflexión:* ${finalNote}`
      : `*Plan Devocional • ${dayLabel}* (${reading})\n\n¡Lectura de hoy completada!`;
    const url = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function handleShareApp() {
    const appUrl = "https://www.plandevocional.com.ar";
    const shareTitle = "Plan Devocional · Centro Cristiano Nueva Vida";
    const shareText =
      "Te comparto la App del Plan Devocional para leer la Biblia en un año:";

    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: appUrl,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
      }
    }

    const waUrl = `https://wa.me/?text=${encodeURIComponent(`${shareText} ${appUrl}`)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");
  }

  async function handleCopyAppLink() {
    const appUrl = "https://www.plandevocional.com.ar";
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(appUrl);
      } else {
        const ta = document.createElement("textarea");
        ta.value = appUrl;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2500);
    } catch {
      const waUrl = `https://wa.me/?text=${encodeURIComponent(appUrl)}`;
      window.open(waUrl, "_blank", "noopener,noreferrer");
    }
  }

  // Active Day Computed Data
  const activeDateObj = useMemo(
    () => isoToDateObj(activeDateIso),
    [activeDateIso]
  );
  const activeReadingIdx = useMemo(
    () => getReadingIndexForUserDate(effectiveStartDate, activeDateIso),
    [effectiveStartDate, activeDateIso]
  );
  const activePersonalDay = useMemo(
    () => getPersonalPlanDayInfo(effectiveStartDate, activeDateIso),
    [effectiveStartDate, activeDateIso]
  );
  const isActiveDayLeapRest =
    activeDateIso >= effectiveStartDate &&
    getReadingIndexForIsoDate(activeDateIso) === null;
  const isActiveDayFuture = activeDateIso > todayIso;
  const activeChapters = useMemo(
    () => (activeReadingIdx !== null ? PARSED_DAYS_PLAN[activeReadingIdx] || [] : []),
    [activeReadingIdx]
  );
  const activeFirstBook = activeChapters[0]
    ? activeChapters[0].replace(/\s+\d+$/, "")
    : isActiveDayLeapRest
      ? "Año bisiesto"
      : "";
  const activeVerse =
    DAILY_VERSES[(activeReadingIdx ?? 0) % DAILY_VERSES.length];
  const activeDoneCount = activeChapters.reduce(
    (acc, _, idx) => acc + (chaptersDone[`${activeDateIso}_${idx}`] ? 1 : 0),
    0
  );
  const activeChapPct =
    activeChapters.length > 0
      ? Math.round((activeDoneCount / activeChapters.length) * 100)
      : 0;
  const activeDayNotes = notesList[activeDateIso] || [];

  // Perpetual Calendar Computed Data for (calYear, calMonth)
  const calData = useMemo(() => {
    const firstDay = new Date(calYear, calMonth, 1);
    const startWeekday = firstDay.getDay();
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const days: Array<{
      dayNum: number;
      dateIso: string;
      dateObj: Date;
      readingIdx: number | null;
      readingLabel: string;
      isBeforeStart: boolean;
      isFuture: boolean;
      isToday: boolean;
      isLeapRest: boolean;
    }> = [];
    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const dateObj = new Date(calYear, calMonth, dayNum);
      const dateIso = formatIsoDate(dateObj);
      const isBeforeStart = dateIso < effectiveStartDate;
      const isLeapRest = !isBeforeStart && getReadingIndexForDate(dateObj) === null;
      const readingIdx = isBeforeStart
        ? null
        : getReadingIndexForUserDate(effectiveStartDate, dateIso);
      days.push({
        dayNum,
        dateIso,
        dateObj,
        readingIdx,
        readingLabel: readingIdx !== null ? READINGS_PLAN[readingIdx] : "",
        isBeforeStart,
        isFuture: dateIso > todayIso,
        isToday: dateIso === focusTodayIso,
        isLeapRest,
      });
    }
    return { startWeekday, days };
  }, [calYear, calMonth, todayIso, effectiveStartDate, focusTodayIso]);

  const isViewingTodayMonth =
    calYear === focusTodayParts.year && calMonth === focusTodayParts.month;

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
            <img src="/plandevocional/logo.jpg" alt="" />
          </div>
          <div>
            <span className="pd-header-title">Plan Devocional</span>
            <span className="pd-header-sub">Centro Cristiano Nueva Vida</span>
          </div>
        </div>
        <div className="pd-header-right">
          <div className="pd-progress-pill">
            {completedDatesInCycle.length} / 365
          </div>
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
          <div className="pd-hero-card pd-loading-card">
            <div className="pd-hero-emblem">
              <img
                src="/plandevocional/logo.jpg"
                alt="Plan Devocional • Centro Cristiano Nueva Vida"
              />
            </div>
            <div className="pd-hero-kicker">CENTRO CRISTIANO NUEVA VIDA</div>
            <div className="pd-loading-status">Cargando Plan Devocional...</div>
          </div>
        </main>
      ) : !user ? (
        <main className="pd-view">
          <div className="pd-hero-card">
            <div className="pd-hero-emblem">
              <img
                src="/plandevocional/logo.jpg"
                alt="Plan Devocional • Centro Cristiano Nueva Vida"
              />
            </div>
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
                      style={{ textTransform: "uppercase" }}
                      placeholder="TU NOMBRE"
                      value={nombreInput}
                      onChange={(e) => {
                        setNombreInput(e.target.value.toLocaleUpperCase("es-AR"));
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
                      style={{ textTransform: "uppercase" }}
                      placeholder="TU APELLIDO"
                      value={apellidoInput}
                      onChange={(e) => {
                        setApellidoInput(e.target.value.toLocaleUpperCase("es-AR"));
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
                      min={PLAN_LAUNCH_DATE_ISO}
                      className="pd-input"
                      value={startDateInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setStartDateInput(
                          val && val < PLAN_LAUNCH_DATE_ISO ? PLAN_LAUNCH_DATE_ISO : val
                        );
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
          {activeTab === "inicio" && (
            <main className="pd-view">
              <div className="pd-hero-card">
                <div className="pd-hero-emblem">
                  <img
                    src="/plandevocional/logo.jpg"
                    alt="Plan Devocional • Centro Cristiano Nueva Vida"
                  />
                </div>
                <div className="pd-hero-kicker">
                  {user.nombre} {user.apellido} · DNI {formatDniDisplay(user.dni)}
                </div>
                <h1 className="pd-hero-title">
                  Plan Devocional
                  <span>Año {currentCycle}</span>
                </h1>
                <p className="pd-hero-desc">
                  Del {formatIsoToDisplayEs(currentCycleRange.startIso)} al{" "}
                  {formatIsoToDisplayEs(currentCycleRange.endIso)}
                </p>
                <div className="pd-hero-actions">
                  <button
                    type="button"
                    className="pd-btn-primary"
                    onClick={openTodayView}
                  >
                    <BookOpen size={18} strokeWidth={2.2} aria-hidden="true" />
                    <span>
                      {todayIso < effectiveStartDate
                        ? `Día 1 · ${formatIsoToDisplayEs(effectiveStartDate)}`
                        : "Lectura de hoy"}
                      {todayReadingIdx !== null
                        ? ` (${READINGS_PLAN[todayReadingIdx]})`
                        : ""}
                    </span>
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
                    <span>Tu progreso (Año {currentCycle})</span>
                  </span>
                  <span>
                    {completedPct}% ({completedDatesInCycle.length} de 365 días)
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
                  <span>{allCompletedDatesDesc.length}</span>
                </div>
                {allCompletedDatesDesc.length === 0 ? (
                  <p className="pd-completed-empty">
                    Todavía no registrás días cumplidos.
                  </p>
                ) : (
                  <div className="pd-completed-list">
                    {allCompletedDatesDesc.map((dIso) => {
                      const dObj = isoToDateObj(dIso);
                      const rLabel = getReadingLabelForUserDate(
                        effectiveStartDate,
                        dIso
                      );
                      const pDay = getPersonalPlanDayInfo(effectiveStartDate, dIso);
                      return (
                        <button
                          key={dIso}
                          type="button"
                          className="pd-list-item completed"
                          onClick={() => openSpecificDate(dIso)}
                        >
                          <div>
                            <div className="pd-list-date">
                              {WEEKDAYS_ES[dObj.getDay()]} {dObj.getDate()} de{" "}
                              {MONTHS_ES[dObj.getMonth()]} {dObj.getFullYear()}
                              {pDay ? ` • Día ${pDay.dayInCycle}` : ""}
                            </div>
                            <div className="pd-list-reading">{rLabel}</div>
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

          {/* VIEW 2: CALENDARIO PERPETUO */}
          {activeTab === "calendario" && (
            <section className="pd-view pd-view-cal">
              <div className="pd-cal-controls">
                <div className="pd-month-nav">
                  <button
                    type="button"
                    className="pd-icon-btn"
                    onClick={() => changeCalMonth(-1)}
                    aria-label="Mes anterior"
                  >
                    <ChevronLeft size={19} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                  <div className="pd-month-label">
                    {MONTHS_ES[calMonth]} {calYear}
                  </div>
                  <button
                    type="button"
                    className="pd-icon-btn"
                    onClick={() => changeCalMonth(1)}
                    aria-label="Mes siguiente"
                  >
                    <ChevronRight size={19} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                </div>
                <div className="pd-cal-right-tools">
                  {!isViewingTodayMonth && (
                    <button
                      type="button"
                      className="pd-today-jump-btn"
                      onClick={jumpCalToToday}
                    >
                      Hoy
                    </button>
                  )}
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
                      ({
                        dayNum,
                        dateIso,
                        readingLabel,
                        isBeforeStart,
                        isFuture,
                        isToday,
                        isLeapRest,
                      }) => {
                        if (isBeforeStart) {
                          return (
                            <div
                              key={dateIso}
                              className="pd-day-tile leap-rest"
                              title={`Tu Plan Devocional comienza el ${formatIsoToDisplayEs(effectiveStartDate)}`}
                            >
                              <div className="pd-day-tile-top">
                                <span>{dayNum}</span>
                              </div>
                            </div>
                          );
                        }
                        if (isLeapRest) {
                          return (
                            <div
                              key={dateIso}
                              className={`pd-day-tile leap-rest ${isToday ? "today" : ""}`}
                              title="29 de febrero (año bisiesto — sin lectura asignada)"
                            >
                              <div className="pd-day-tile-top">
                                <span>{dayNum}</span>
                              </div>
                            </div>
                          );
                        }
                        const done = isIsoDateCompleted(
                          dateIso,
                          chaptersDone,
                          effectiveStartDate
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
                            key={dateIso}
                            type="button"
                            className={cls}
                            onClick={() => openSpecificDate(dateIso)}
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
                  {calData.days.map(
                    ({
                      dayNum,
                      dateIso,
                      dateObj,
                      readingLabel,
                      isBeforeStart,
                      isFuture,
                      isLeapRest,
                    }) => {
                      if (isBeforeStart) {
                        return null;
                      }
                      if (isLeapRest) {
                        return (
                          <div
                            key={dateIso}
                            className="pd-list-item locked"
                            style={{ cursor: "default" }}
                          >
                            <div>
                              <div className="pd-list-date">
                                {WEEKDAYS_ES[dateObj.getDay()]} {dayNum} de{" "}
                                {MONTHS_ES[calMonth]} {calYear}
                              </div>
                              <div className="pd-list-reading">
                                Año bisiesto — sin lectura asignada
                              </div>
                            </div>
                          </div>
                        );
                      }
                      const done = isIsoDateCompleted(
                        dateIso,
                        chaptersDone,
                        effectiveStartDate
                      );
                      const personalDay = getPersonalPlanDayInfo(
                        effectiveStartDate,
                        dateIso
                      );
                      return (
                        <button
                          key={dateIso}
                          type="button"
                          className={`pd-list-item ${
                            done
                              ? "completed strike-done"
                              : isFuture
                                ? "locked"
                                : ""
                          }`}
                          onClick={() => openSpecificDate(dateIso)}
                        >
                          <div>
                            <div className="pd-list-date">
                              {WEEKDAYS_ES[dateObj.getDay()]} {dayNum} de{" "}
                              {MONTHS_ES[calMonth]} {calYear}
                              {personalDay
                                ? ` • Día ${personalDay.dayInCycle}`
                                : ""}
                            </div>
                            <div className="pd-list-reading">
                              {readingLabel}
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
                    }
                  )}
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
                  disabled={activeDateIso <= effectiveStartDate}
                  onClick={() => changeActiveDate(-1)}
                  aria-label="Día anterior"
                >
                  <ChevronLeft size={19} strokeWidth={2.4} aria-hidden="true" />
                </button>
                <div className="pd-day-switcher-center">
                  <span className="pd-day-switcher-book">{activeFirstBook}</span>
                  <span className="pd-day-switcher-num">
                    {isActiveDayLeapRest
                      ? "29 de Febrero"
                      : activePersonalDay
                        ? `Día ${activePersonalDay.dayInCycle}`
                        : `${activeDateObj.getDate()} de ${MONTHS_ES[activeDateObj.getMonth()]}`}
                  </span>
                  <span className="pd-day-switcher-date">
                    {WEEKDAYS_ES[activeDateObj.getDay()]},{" "}
                    {activeDateObj.getDate()} de{" "}
                    {MONTHS_ES[activeDateObj.getMonth()]} de{" "}
                    {activeDateObj.getFullYear()}
                  </span>
                </div>
                <button
                  type="button"
                  className="pd-icon-btn"
                  onClick={() => changeActiveDate(1)}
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

              {isActiveDayLeapRest ? (
                <div className="pd-chapters-box">
                  <div className="pd-chapters-header">
                    <span className="pd-chapters-title">
                      Día libre (año bisiesto)
                    </span>
                  </div>
                  <p className="pd-completed-empty" style={{ marginTop: 0 }}>
                    El 29 de febrero no tiene lectura asignada. Podés usarlo
                    para repasar o recuperar algún día pendiente desde el
                    Calendario.
                  </p>
                </div>
              ) : (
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
                        {formatIsoToDisplayEs(activeDateIso)}. Podés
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
                      const key = `${activeDateIso}_${cIdx}`;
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
                          onClick={() => toggleChapter(activeDateIso, cIdx)}
                        >
                          <div className="pd-chap-checkbox">
                            {isActiveDayFuture ? (
                              <Lock
                                size={13}
                                strokeWidth={2.4}
                                aria-hidden="true"
                              />
                            ) : isDone ? (
                              <Check
                                size={14}
                                strokeWidth={3}
                                aria-hidden="true"
                              />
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
                            <div
                              className="pd-chap-right-tick"
                              aria-hidden="true"
                            >
                              <Check size={16} strokeWidth={2.8} />
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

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
                    <Share2 size={16} strokeWidth={2.2} />
                  </span>
                  <span>Compartir la App</span>
                </h3>
                <div className="pd-share-app-actions">
                  <button
                    type="button"
                    className="pd-btn-primary"
                    onClick={handleShareApp}
                  >
                    <Share2 size={16} strokeWidth={2.3} aria-hidden="true" />
                    <span>Compartir</span>
                  </button>
                  <button
                    type="button"
                    className="pd-btn-outline"
                    onClick={handleCopyAppLink}
                  >
                    {shareCopied ? (
                      <>
                        <Check size={16} strokeWidth={2.5} aria-hidden="true" />
                        <span>Copiado</span>
                      </>
                    ) : (
                      <>
                        <Copy size={16} strokeWidth={2.2} aria-hidden="true" />
                        <span>Copiar enlace</span>
                      </>
                    )}
                  </button>
                </div>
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
