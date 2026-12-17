/**
 * @file hooks/use-copy-previous-month.ts
 * @description Copiar al mes seleccionado los gastos fijos, los ingresos y las aportaciones del mes
 *              anterior (3.1.1: separado de `app/page.tsx`). Se copia solo lo que el mes aún no tiene,
 *              para no duplicar; las copias se fechan el día 1 y conservan su categoría.
 *
 *              Por persona (3.15.0): lo que falta se mira por tipo Y por dueño (antes, una nómina apuntada
 *              a mano impedía copiar los ingresos de la pareja), y lo que la pareja oculta no se copia:
 *              se queda para ella, que al entrar ve un aviso con lo suyo que falta (`mineMissing`) y lo
 *              copia revisando sus importes.
 *
 *              Uno a uno (3.18.2): los fijos y los ingresos se comparan también por nombre. Antes, con un
 *              solo gasto fijo en el mes (apuntado a mano o pasado del anterior) no se copiaba ningún otro.
 *
 *              Identificador fijo (3.21.0): la copia de un movimiento a un mes tiene siempre el mismo
 *              (`copyIdFor`). Si las dos personas copian a la vez, o una sin conexión, las dos escriben el
 *              mismo documento en vez de sumar dos juegos de fijos.
 */

"use client"

import { useCallback, useMemo, useState } from "react"
import type { Transaction, TransactionFormData } from "@/types"
import type { CopyAmounts } from "@/components/confirm-copy-modal"
import type { Flash } from "@/components/flash-message"
import { isClosingAdjustment, isContribution } from "@/lib/aggregations"
import { normalizeName } from "@/lib/categories"
import { getMonthName, getPreviousMonthYear } from "@/lib/utils"
import { belongsOnlyTo, type Person } from "@/lib/privacy"

export const isFixedExpense = (t: Transaction) => t.type === "expense" && t.category === "fixed"
// Los ajustes de cierre de informe (ver monthly-report-modal) no se copian al mes siguiente.
const isCopyableIncome = (t: Transaction) => t.type === "income" && !isClosingAdjustment(t)
// Las aportaciones a la cuenta compartida se copian como los fijos y los ingresos.
const isCopyableContribution = (t: Transaction) => isContribution(t)

/** Tipo de copia de una transacción (o `null` si no se copia). */
const copyKindOf = (t: Transaction) =>
  isFixedExpense(t) ? "fixed" : isCopyableIncome(t) ? "income" : isCopyableContribution(t) ? "contribution" : null
/** Nombre con el que se copia: sin el sufijo " (copiado)" que dejaban versiones anteriores. */
const copyNameOf = (t: Transaction) => t.name.replace(/( \(copiado\))+$/, "")
/** Su tipo de copia y su dueño. */
const copyGroupOf = (t: Transaction) => `${copyKindOf(t)}:${t.owner}`
/**
 * Hueco que ocupa en el mes: si el mes ya tiene uno igual, no se copia. Una aportación es la de cada uno,
 * se llame como se llame (su nombre lleva el de la persona, que puede cambiar).
 */
const copySlotOf = (t: Transaction) =>
  isCopyableContribution(t) ? copyGroupOf(t) : `${copyGroupOf(t)}:${normalizeName(copyNameOf(t))}`

interface UseCopyPreviousMonthOptions {
  selectedMonth: number
  selectedYear: number
  /** Transacciones del mes seleccionado. */
  monthTransactions: Transaction[]
  getTransactionsForMonth: (month: number, year: number) => Transaction[]
  addTransaction: (transaction: TransactionFormData, id?: string) => void
  onFlash: (flash: Flash) => void
  /** Si la pareja oculta el importe: esas transacciones no se copian, las copia ella. */
  isAmountHidden?: (t: Transaction) => boolean
  /** Mi rol en el hogar (`null` sin hogar en la nube): para saber qué falta de lo mío. */
  viewer?: Person | null
}

/**
 * Identificador de la copia de una transacción a un mes: siempre el mismo para el mismo origen y mes.
 * Dos resúmenes de 53 bits (cyrb53) con semillas distintas; con el prefijo no choca con los aleatorios.
 */
export function copyIdFor(sourceId: string, year: number, month: number): string {
  const text = `${sourceId}>${year}-${String(month).padStart(2, "0")}`
  const hash = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed
    let h2 = 0x41c6ce57 ^ seed
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      h1 = Math.imul(h1 ^ c, 2654435761)
      h2 = Math.imul(h2 ^ c, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0")
  }
  return `copy-${hash(1)}${hash(2)}`
}

/** Lo que se copia, solo lo que hay y en su número: «2 gastos fijos y 1 ingreso» (3.19.0). */
export function describeCopy(counts: { expenseCount: number; incomeCount: number; contributionCount?: number }): string {
  const parts = [
    { count: counts.expenseCount, one: "gasto fijo", many: "gastos fijos" },
    { count: counts.incomeCount, one: "ingreso", many: "ingresos" },
    { count: counts.contributionCount ?? 0, one: "aportación", many: "aportaciones" },
  ]
  return new Intl.ListFormat("es", { type: "conjunction" }).format(
    parts.filter(({ count }) => count > 0).map(({ count, one, many }) => `${count} ${count === 1 ? one : many}`),
  )
}

export function useCopyPreviousMonth({
  selectedMonth,
  selectedYear,
  monthTransactions,
  getTransactionsForMonth,
  addTransaction,
  onFlash,
  isAmountHidden = () => false,
  viewer = null,
}: UseCopyPreviousMonthOptions) {
  const [isConfirmOpen, setIsConfirmOpen] = useState(false)
  const [transactionsToCopy, setTransactionsToCopy] = useState<Transaction[]>([])

  // Lo del mes anterior que aún falta en el mes seleccionado. Con dos iguales (dos seguros con el mismo
  // nombre), cada una que ya esté cubre solo una.
  const missing = useMemo(() => {
    const { month, year } = getPreviousMonthYear(selectedMonth, selectedYear)
    const present = new Map<string, number>()
    for (const t of monthTransactions) {
      if (copyKindOf(t)) present.set(copySlotOf(t), (present.get(copySlotOf(t)) ?? 0) + 1)
    }
    return getTransactionsForMonth(month, year).filter((t) => {
      if (!copyKindOf(t)) return false
      const left = present.get(copySlotOf(t)) ?? 0
      if (left === 0) return true
      if (!isCopyableContribution(t)) present.set(copySlotOf(t), left - 1)
      return false
    })
  }, [selectedMonth, selectedYear, monthTransactions, getTransactionsForMonth])
  // Lo que copio yo: todo lo que falta menos lo que mi pareja me oculta.
  const copyable = useMemo(() => missing.filter((t) => !isAmountHidden(t)), [missing, isAmountHidden])
  // Lo mío que falta cuando el mes ya está preparado: tiene algo copiable que no es solo mío (mi pareja
  // copió lo suyo y lo compartido). Lo que apunto yo a mano no cuenta como «preparado». Solo avisa si de ese
  // tipo no hay nada mío: si quité o renombré un fijo a propósito, no insiste.
  const mineMissing = useMemo(() => {
    if (!viewer || !monthTransactions.some((t) => copyKindOf(t) && !belongsOnlyTo(t, viewer))) return []
    const groups = new Set(monthTransactions.filter((t) => copyKindOf(t)).map(copyGroupOf))
    return missing.filter((t) => belongsOnlyTo(t, viewer) && !groups.has(copyGroupOf(t)))
  }, [viewer, monthTransactions, missing])

  // Las aportaciones solo faltan si el mes anterior las tenía (sin cuenta compartida no hay nada que copiar).
  const previousMonthHasContributions = useMemo(() => {
    const { month, year } = getPreviousMonthYear(selectedMonth, selectedYear)
    return getTransactionsForMonth(month, year).some(isCopyableContribution)
  }, [selectedMonth, selectedYear, getTransactionsForMonth])
  const hasNothingToCopy = copyable.length === 0
  // Lo que falta y no copio yo porque es de mi pareja y me lo oculta.
  const leftForPartner = missing.length - copyable.length

  const prepare = useCallback(() => {
    // El origen es el mes ANTERIOR al mes seleccionado (no al mes real de hoy).
    const { month: sourceMonth, year: sourceYear } = getPreviousMonthYear(selectedMonth, selectedYear)
    if (copyable.length === 0) {
      onFlash({
        text: `No hay gastos fijos, ingresos ni aportaciones en ${getMonthName(sourceMonth)} ${sourceYear} para copiar.`,
        tone: "error",
      })
      return
    }
    setTransactionsToCopy(copyable)
    setIsConfirmOpen(true)
  }, [selectedMonth, selectedYear, copyable, onFlash])

  const counts = {
    expenseCount: transactionsToCopy.filter(isFixedExpense).length,
    incomeCount: transactionsToCopy.filter(isCopyableIncome).length,
    contributionCount: transactionsToCopy.filter(isCopyableContribution).length,
  }

  const confirm = useCallback(
    (amounts: CopyAmounts) => {
      // Las copias se fechan el día 1 del mes SELECCIONADO (string directo, sin conversión a UTC).
      const formattedDate = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}-01`
      transactionsToCopy.forEach((transaction) => {
        addTransaction({
          type: transaction.type,
          category: transaction.category,
          name: copyNameOf(transaction),
          // Importe revisado en el modal ("Revisar importes"), o el del mes anterior.
          amount: amounts[transaction.id] ?? transaction.amount,
          owner: transaction.owner,
          person1Percentage: transaction.person1Percentage ?? 50,
          person2Percentage: transaction.person2Percentage ?? 50,
          date: formattedDate,
          nonComputable: transaction.nonComputable,
          // La copia conserva la categoría de la original (antes quedaba en "Sin categoría").
          categoryId: transaction.categoryId,
        }, copyIdFor(transaction.id, selectedYear, selectedMonth))
      })

      const expenseCount = transactionsToCopy.filter(isFixedExpense).length
      const incomeCount = transactionsToCopy.filter(isCopyableIncome).length
      const contributionCount = transactionsToCopy.filter(isCopyableContribution).length
      setIsConfirmOpen(false)
      setTransactionsToCopy([])
      const copied = describeCopy({ expenseCount, incomeCount, contributionCount })
      onFlash({ text: `Copiado a ${getMonthName(selectedMonth)} ${selectedYear}: ${copied}.`, tone: "success" })
    },
    [transactionsToCopy, selectedMonth, selectedYear, addTransaction, onFlash],
  )

  return {
    isConfirmOpen,
    closeConfirm: () => setIsConfirmOpen(false),
    transactionsToCopy,
    counts,
    hasNothingToCopy,
    leftForPartner,
    mineMissing,
    previousMonthHasContributions,
    prepare,
    confirm,
  }
}
