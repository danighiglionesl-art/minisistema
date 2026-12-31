"use client";

import React, { useState } from "react";

interface DeleteAccountFormProps {
  tenantSlug: string;
  fantasyName: string;
  accentHex: string;
}

export function DeleteAccountForm({
  tenantSlug,
  fantasyName,
  accentHex,
}: DeleteAccountFormProps) {
  const [email, setEmail] = useState("");
  const [credential, setCredential] = useState("");
  const [step, setStep] = useState<"form" | "confirm" | "done">("form");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const handlePrepare = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    const cleanEmail = email.trim().toLowerCase();
    const cleanCred = credential.trim();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setErrorMsg("Ingresá un correo electrónico válido.");
      return;
    }
    if (!cleanCred) {
      setErrorMsg("Ingresá tu contraseña o DNI para verificar tu identidad.");
      return;
    }
    setEmail(cleanEmail);
    setStep("confirm");
  };

  const handleConfirmDelete = async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const res = await fetch("/sistema/api/clientes.php", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ERP-Tenant": tenantSlug,
        },
        body: JSON.stringify({
          action: "delete_client_account",
          email: email.trim().toLowerCase(),
          credential: credential.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setErrorMsg(
          data?.message ||
            "No pudimos verificar tus datos. Revisá tu correo y contraseña o DNI."
        );
        setStep("form");
        return;
      }
      setSuccessMsg(
        data?.message ||
          `Tu cuenta de ${fantasyName} fue eliminada correctamente.`
      );
      setStep("done");
    } catch {
      setErrorMsg("Error de conexión. Intentá nuevamente en unos segundos.");
      setStep("form");
    } finally {
      setLoading(false);
    }
  };

  if (step === "done") {
    return (
      <div className="mt-6 rounded-2xl border border-emerald-400/40 bg-emerald-500/10 p-5 text-sm text-emerald-100">
        <p className="font-extrabold text-emerald-300">Cuenta eliminada</p>
        <p className="mt-1.5">{successMsg}</p>
      </div>
    );
  }

  return (
    <form onSubmit={handlePrepare} className="mt-6 space-y-4">
      <div>
        <label
          htmlFor="del-email"
          className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-white/80"
        >
          Correo electrónico de tu cuenta
        </label>
        <input
          id="del-email"
          type="email"
          required
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value.toLowerCase())}
          placeholder="tucorreo@ejemplo.com"
          disabled={step === "confirm" || loading}
          className="w-full rounded-xl border border-white/20 bg-black/30 px-4 py-3 text-sm text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none disabled:opacity-60"
        />
      </div>

      <div>
        <label
          htmlFor="del-credential"
          className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-white/80"
        >
          Contraseña o DNI (si ingresás con Google)
        </label>
        <input
          id="del-credential"
          type="password"
          required
          value={credential}
          onChange={(e) => setCredential(e.target.value)}
          placeholder="Tu contraseña o número de DNI"
          disabled={step === "confirm" || loading}
          className="w-full rounded-xl border border-white/20 bg-black/30 px-4 py-3 text-sm text-white placeholder:text-white/40 focus:border-white/50 focus:outline-none disabled:opacity-60"
        />
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-400/40 bg-red-500/15 px-4 py-3 text-sm font-semibold text-red-200">
          {errorMsg}
        </div>
      )}

      {step === "form" ? (
        <button
          type="submit"
          className="w-full rounded-xl px-4 py-3 text-sm font-extrabold text-black transition-opacity hover:opacity-90 cursor-pointer"
          style={{ backgroundColor: accentHex }}
        >
          Continuar con la eliminación
        </button>
      ) : (
        <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4 space-y-3">
          <p className="text-sm font-bold text-amber-200">
            ¿Confirmás la eliminación definitiva de la cuenta{" "}
            <span className="underline">{email}</span> en {fantasyName}?
          </p>
          <p className="text-xs text-white/75">
            Esta acción cierra tu acceso a la App y elimina tus datos personales de perfil.
          </p>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => setStep("form")}
              className="rounded-xl border border-white/25 bg-white/10 px-4 py-2.5 text-sm font-bold text-white hover:bg-white/15 cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={handleConfirmDelete}
              className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-extrabold text-white hover:bg-red-500 cursor-pointer disabled:opacity-50"
            >
              {loading ? "Eliminando..." : "Confirmar eliminación"}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
