/**
 * @file lib/closing-pending.ts
 * @description Pendientes al cerrar un mes (3.14.0). El cierre compara el dinero real con el balance del
 *              mes, que cuenta todos los gastos, pagados o no: un gasto aún sin cobrar haría salir un
 *              ajuste de más ese mes y uno de menos el siguiente. Antes de cerrar un mes (también el actual) se
 *              decide qué pasa con cada gasto o aportación sin pagar:
 *
 *              - «paid»: ya está pagado (se marca).
 *              - «move»: llega tarde; pasa al día 1 del mes siguiente, aún pendiente. Si ese mes ya está
 *                cerrado, al primero que siga abierto (3.18.2): el dinero real de un mes cerrado ya lo
 *                tiene en cuenta, y volvería a descontarse.
 *              - «drop»: no se pagará. Un gasto fijo se queda a 0 € (sigue en el mes y se copia a los
 *                siguientes); un gasto variable o una aportación se borra.
 */

import type { Transaction } from "@/types"
import { isPayable } from "@/lib/aggregations"
import { getNextMonthYear } from "@/lib/utils"

export type PendingDecision = "paid" | "move" | "drop"

/** Lo que hace «No se pagará» con una transacción: dejarla a 0 € (fijos) o borrarla. */
export type DropAction = "zero" | "delete"

/**
 * @function previewPending
 * @description Las transacciones como quedarían con el plan, sin guardar nada (3.18.2): con ellas calcula
 *              el cierre, y los cambios solo se aplican al generar el informe. Lo marcado como pagado no
 *              cambia ninguna cuenta.
 */
export function previewPending(transactions: Transaction[], plan: PendingPlan | null): Transaction[] {
  if (!plan) return transactions
  const moved = new Map(plan.moved.map(({ id, date }) => [id, date]))
  const zeroed = new Set(plan.zeroed)
  const deleted = new Set(plan.deleted)
  return transactions
    .filter((t) => !deleted.has(t.id))
    .map((t) => (moved.has(t.id) ? { ...t, date: moved.get(t.id)! } : zeroed.has(t.id) ? { ...t, amount: 0 } : t))
}

/** Gastos y aportaciones del mes aún sin pagar (ni enviar). */
export function pendingAtClose(monthTransactions: Transaction[]): Transaction[] {
  return monthTransactions.filter((t) => isPayable(t) && !t.paid)
}

export function dropActionFor(t: Pick<Transaction, "type" | "category">): DropAction {
  return t.type === "expense" && t.category === "fixed" ? "zero" : "delete"
}

/** El primer mes sin cerrar después del indicado: a él pasan los pendientes que llegan tarde. */
export function nextOpenMonth(
  month: number,
  year: number,
  isClosed: (month: number, year: number) => boolean,
): { month: number; year: number } {
  let next = getNextMonthYear(month, year)
  while (isClosed(next.month, next.year)) next = getNextMonthYear(next.month, next.year)
  return next
}

export interface PendingPlan {
  /** A marcar como pagadas. */
  paid: string[]
  /** A pasar de mes: id → fecha nueva. */
  moved: { id: string; date: string }[]
  /** Fijos que se quedan a 0 € (y pagados). */
  zeroed: string[]
  /** A borrar. */
  deleted: string[]
}

/**
 * @function planPending
 * @description Convierte las decisiones de la ventana en los cambios a hacer. Lo que no tenga
 *              decisión no se toca.
 * @param target - El mes al que pasa lo que llega tarde (ver `nextOpenMonth`).
 */
export function planPending(
  pending: Transaction[],
  decisions: Record<string, PendingDecision>,
  target: { month: number; year: number },
): PendingPlan {
  const firstDay = `${target.year}-${String(target.month).padStart(2, "0")}-01`
  const plan: PendingPlan = { paid: [], moved: [], zeroed: [], deleted: [] }
  for (const t of pending) {
    const decision = decisions[t.id]
    if (decision === "paid") plan.paid.push(t.id)
    else if (decision === "move") plan.moved.push({ id: t.id, date: `${firstDay}${t.date.slice(10)}` }) // Conserva la hora, si la hay.
    else if (decision === "drop") (dropActionFor(t) === "zero" ? plan.zeroed : plan.deleted).push(t.id)
  }
  return plan
}
