/**
 * @file hooks/use-month-closing.ts
 * @description El flujo del cierre de un mes (3.22.1), que antes vivía suelto en `app/page.tsx`:
 *
 *              1. `openClosing(mes, año)`: si al mes le queda algo sin pagar, primero se decide qué pasa con
 *                 ello (ventana de pendientes, ver `lib/closing-pending.ts`); si no, se abre el cierre.
 *              2. `confirmPending(decisiones)`: lo decidido se guarda como plan, sin aplicarlo todavía.
 *              3. `submitReport(informe, ajustes)`: aplica el plan, guarda el informe con sus ajustes y avisa
 *                 si los cierres siguientes con compartida dejan de cuadrar.
 *
 *              Si se cancela en cualquier paso, no cambia nada.
 */

import { useCallback, useMemo, useState } from "react"
import type { MonthlyReport, Transaction } from "@/types"
import type { useFinancialData } from "@/hooks/use-financial-data"
import type { Flash } from "@/components/flash-message"
import { nextOpenMonth, pendingAtClose, planPending, previewPending, type PendingDecision, type PendingPlan } from "@/lib/closing-pending"
import { laterSharedClosings, sharedBalanceUntil } from "@/lib/shared-account"
import { addMoney, isZeroMoney, subtractMoney } from "@/lib/money"
import { formatMonthYear, getCurrentMonth, getCurrentYear, getPreviousMonthYear } from "@/lib/utils"

type FinancialData = ReturnType<typeof useFinancialData>

/** Lo que la ventana del cierre manda al guardar: el informe sin lo que se calcula al guardarlo. */
export type ReportSubmission = Omit<
  MonthlyReport,
  | "id"
  | "createdAt"
  | "transactions"
  | "totalIncome"
  | "totalExpenses"
  | "person1Income"
  | "person2Income"
  | "person1Expenses"
  | "person2Expenses"
>

export function useMonthClosing(
  financial: Pick<
    FinancialData,
    | "data"
    | "getTransactionsForMonth"
    | "getExistingReport"
    | "setTransactionsPaid"
    | "updateTransaction"
    | "deleteTransaction"
    | "createOrUpdateReport"
  >,
  options: { isTourActive: boolean; setFlash: (flash: Flash | null) => void },
) {
  const { data, getTransactionsForMonth, getExistingReport, setTransactionsPaid, updateTransaction, deleteTransaction, createOrUpdateReport } =
    financial
  const { isTourActive, setFlash } = options

  const [month, setMonth] = useState(getCurrentMonth())
  const [year, setYear] = useState(getCurrentYear())
  const [isReportModalOpen, setIsReportModalOpen] = useState(false)
  // Pendientes del mes que se va a cerrar (3.14.0): con ellos, la ventana de pendientes está abierta.
  const [pendingToClose, setPendingToClose] = useState<Transaction[] | null>(null)
  // Lo decidido con ellos: se aplica al generar el informe, no antes (si se cancela, no cambia nada).
  const [pendingPlan, setPendingPlan] = useState<PendingPlan | null>(null)

  // Abre el cierre de un mes. Si le queda algo sin pagar, antes se decide qué pasa con ello (3.14.0);
  // también en el mes en curso (3.14.1): si se cierra, es que ya acabó.
  const openClosing = (closeMonth: number, closeYear: number) => {
    setMonth(closeMonth)
    setYear(closeYear)
    setPendingPlan(null)
    const pending = pendingAtClose(getTransactionsForMonth(closeMonth, closeYear))
    if (pending.length > 0) setPendingToClose(pending)
    else setIsReportModalOpen(true)
  }

  /** El tour abre la ventana del cierre del mes actual, sin pendientes, para enseñarla por dentro. */
  const setTourClosingOpen = useCallback((open: boolean) => {
    if (open) {
      setMonth(getCurrentMonth())
      setYear(getCurrentYear())
    }
    setIsReportModalOpen(open)
  }, [])

  // A qué mes pasa lo que llega tarde: el primero sin cerrar (ver `nextOpenMonth`).
  const pendingMoveTo = nextOpenMonth(month, year, (m, y) => Boolean(getExistingReport(m, y)))

  const confirmPending = (decisions: Record<string, PendingDecision>) => {
    setPendingPlan(planPending(pendingToClose ?? [], decisions, pendingMoveTo))
    setPendingToClose(null)
    setIsReportModalOpen(true)
  }

  const cancelPending = () => setPendingToClose(null)

  const applyPendingPlan = (plan: PendingPlan) => {
    if (plan.paid.length) setTransactionsPaid(plan.paid, true)
    for (const { id, date } of plan.moved) updateTransaction(id, { date })
    for (const id of plan.zeroed) updateTransaction(id, { amount: 0 })
    if (plan.zeroed.length) setTransactionsPaid(plan.zeroed, true)
    for (const id of plan.deleted) deleteTransaction(id)
  }

  const closeReportModal = () => {
    setIsReportModalOpen(false)
    setPendingPlan(null)
  }

  // Lo que ve la ventana de cierre: las transacciones con lo decidido ya aplicado.
  const closingTransactions = useMemo(() => previewPending(data.transactions, pendingPlan), [data.transactions, pendingPlan])
  const closingMonthTransactions = useMemo(
    () => closingTransactions.filter((t) => t.date.startsWith(`${year}-${String(month).padStart(2, "0")}`)),
    [closingTransactions, month, year],
  )

  // Cierres posteriores con compartida que aún se pueden actualizar (el mes anterior y el actual; los más
  // antiguos son de solo lectura). Con actualizar esos basta: su saldo arrastra todo lo de antes.
  const laterClosingsToUpdate = (fromMonth: number, fromYear: number) => {
    const current = { month: getCurrentMonth(), year: getCurrentYear() }
    const previous = getPreviousMonthYear(current.month, current.year)
    return laterSharedClosings(data.reports, fromMonth, fromYear).filter(
      (r) => (r.month === previous.month && r.year === previous.year) || (r.month === current.month && r.year === current.year),
    )
  }

  const submitReport = (report: ReportSubmission, adjustments: Omit<Transaction, "id" | "createdAt">[]) => {
    const { month: reportMonth, year: reportYear } = report
    const existingReport = getExistingReport(reportMonth, reportYear)
    // Saldo de la compartida al acabar el mes, antes de este cierre (con el ajuste que ya tuviera).
    const previousShared = addMoney(
      sharedBalanceUntil(data.transactions, reportMonth, reportYear).shared,
      existingReport?.sharedAdjustment ?? 0,
    )
    if (pendingPlan) applyPendingPlan(pendingPlan)
    createOrUpdateReport(report, adjustments, existingReport?.id)
    closeReportModal()
    // Si cambia el saldo de la compartida, los cierres siguientes con compartida dejan de cuadrar. También
    // al cerrar por primera vez un mes anterior a otro ya cerrado (3.18.2).
    const { sharedRealMoney } = report
    const hasLater = laterSharedClosings(data.reports, reportMonth, reportYear).length > 0
    if (hasLater && sharedRealMoney !== undefined && !isZeroMoney(subtractMoney(sharedRealMoney, previousShared))) {
      const next = laterClosingsToUpdate(reportMonth, reportYear)[0]
      setFlash({
        text: next
          ? `Informe guardado. Actualiza ahora el cierre de ${formatMonthYear(next.month, next.year)} para que la compartida vuelva a cuadrar.`
          : "Informe guardado. La compartida volverá a cuadrar al cerrar el próximo mes con su saldo real.",
        tone: "warning",
      })
    } else if (!isTourActive) {
      // También quita el aviso de un cierre anterior que pedía actualizar este.
      setFlash({ text: `${formatMonthYear(reportMonth, reportYear)} ${existingReport ? "actualizado" : "cerrado"}.`, tone: "success" })
    }
  }

  return {
    month,
    year,
    isReportModalOpen,
    pendingToClose,
    pendingMoveTo,
    closingTransactions,
    closingMonthTransactions,
    existingReport: getExistingReport(month, year),
    laterSharedReports: laterClosingsToUpdate(month, year),
    openClosing,
    setTourClosingOpen,
    confirmPending,
    cancelPending,
    closeReportModal,
    submitReport,
  }
}
