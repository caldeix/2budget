/**
 * @file components/lazy-windows.tsx
 * @description Ventanas que no hacen falta para entrar en la app (3.20.0): su código se descarga aparte,
 *              cuando la página ya se ve (`preloadWindows`), en vez de retrasar la primera carga.
 *              Se precargan todas enseguida para que también se puedan abrir sin conexión.
 */

"use client"

import type { ComponentType } from "react"
import dynamic from "next/dynamic"
import { Modal } from "@/components/ui/modal"
import { Button } from "@/components/ui/button"

/** No se ha podido descargar la ventana: sin conexión, o la app se ha actualizado mientras estaba abierta. */
function WindowUnavailable({ onClose }: { onClose?: () => void }) {
  return (
    <Modal isOpen onClose={onClose ?? (() => window.location.reload())} title="No se ha podido abrir" size="sm">
      <div className="p-6 space-y-4">
        <p className="text-sm text-muted-foreground">
          Esta parte de la app no se ha podido descargar. Comprueba la conexión y recarga la página; tus datos no se han
          tocado.
        </p>
        <Button type="button" className="w-full" onClick={() => window.location.reload()}>
          Recargar
        </Button>
      </div>
    </Modal>
  )
}

const loaders: (() => Promise<unknown>)[] = []

/** Componente que se descarga aparte; si no se puede, en su lugar sale `WindowUnavailable`. */
function lazyWindow<P>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  loaders.push(load)
  return dynamic<P>(() => load().catch(() => WindowUnavailable as ComponentType<P>))
}

export const MonthlyReportModal = lazyWindow(() => import("@/components/monthly-report-modal").then((m) => m.MonthlyReportModal))
export const ReportDetailModal = lazyWindow(() => import("@/components/report-detail-modal").then((m) => m.ReportDetailModal))
export const SettingsModal = lazyWindow(() => import("@/components/settings-modal").then((m) => m.SettingsModal))
export const DocumentationModal = lazyWindow(() => import("@/components/documentation-modal").then((m) => m.DocumentationModal))
export const AccountModal = lazyWindow(() => import("@/components/account-modal").then((m) => m.AccountModal))
export const AnnualSummaryModal = lazyWindow(() => import("@/components/annual-summary-modal").then((m) => m.AnnualSummaryModal))
export const EvolutionModal = lazyWindow(() => import("@/components/evolution-modal").then((m) => m.EvolutionModal))
export const CategoriesModal = lazyWindow(() => import("@/components/categories-modal").then((m) => m.CategoriesModal))
export const AppTour = lazyWindow(() => import("@/components/app-tour").then((m) => m.AppTour))

/** Descarga ya el código de todas, para que abrirlas sea inmediato. Un fallo se ve al abrir la ventana. */
export function preloadWindows(): void {
  for (const load of loaders) load().catch(() => undefined)
}
