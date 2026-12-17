/**
 * @file lib/closing.ts
 * @description Cálculos del cierre de un mes, sin pantalla (3.22.1). Antes vivían dentro de la ventana del
 *              cierre (`components/monthly-report-modal.tsx`), mezclados con su estado:
 *
 *              - `closingAdjustmentTransactions`: los apuntes que cuadran lo calculado con el dinero real.
 *              - `isLargeAdjustment`: si un ajuste es tan grande que conviene revisarlo antes de cerrar.
 *              - `accountsChangedSinceClosing`: qué cuentas han cambiado desde un cierre anterior.
 */

import type { Transaction } from "@/types"
import { isZeroMoney, subtractMoney } from "@/lib/money"
import { formatMonthYear, getLastDateOfMonth } from "@/lib/utils"

export type AdjustmentTransaction = Omit<Transaction, "id" | "createdAt">

/** Un ajuste así de grande suele ser un importe mal escrito o algo sin apuntar (3.19.0). */
const LARGE_ADJUSTMENT = 200
/** Y que además pase de esta parte de lo que se ha movido en el mes. */
const LARGE_ADJUSTMENT_SHARE = 0.2

/**
 * @function closingAdjustmentTransactions
 * @description Un apunte por cada cuenta con ajuste (positivo: ingreso; negativo: gasto), fechado el
 *              último día del mes. El de la compartida va a medias, así que cae en la compartida. Un
 *              ajuste de cierre siempre computa y nunca queda pendiente de pagar.
 */
export function closingAdjustmentTransactions(params: {
  month: number
  year: number
  person1Name: string
  person2Name: string
  person1Adjustment: number
  person2Adjustment: number
  sharedAdjustment: number
}): AdjustmentTransaction[] {
  const { month, year } = params
  const date = getLastDateOfMonth(month, year)
  const closing = formatMonthYear(month, year)
  const accounts: { adjustment: number; label: string; owner: Transaction["owner"]; p1: number }[] = [
    { adjustment: params.person1Adjustment, label: params.person1Name, owner: "person1", p1: 100 },
    { adjustment: params.person2Adjustment, label: params.person2Name, owner: "person2", p1: 0 },
    { adjustment: params.sharedAdjustment, label: "Compartida", owner: "both", p1: 50 },
  ]
  return accounts
    .filter((account) => !isZeroMoney(account.adjustment))
    .map((account) => ({
      type: account.adjustment > 0 ? "income" : "expense",
      category: account.adjustment > 0 ? "income" : "variable",
      name: `Ajuste ${account.label} - Cierre ${closing}`,
      amount: Math.abs(account.adjustment),
      owner: account.owner,
      person1Percentage: account.p1,
      person2Percentage: 100 - account.p1,
      nonComputable: false,
      paid: true,
      closingAdjustment: true,
      date,
    }))
}

/**
 * @function isLargeAdjustment
 * @description Si el mayor ajuste pasa de `LARGE_ADJUSTMENT` y de `LARGE_ADJUSTMENT_SHARE` de lo que se
 *              ha movido en el mes (ingresos más gastos): entonces se pide revisarlo antes de cerrar.
 */
export function isLargeAdjustment(adjustments: number[], totalIncome: number, totalExpenses: number): boolean {
  const largest = Math.max(0, ...adjustments.map(Math.abs))
  return largest >= LARGE_ADJUSTMENT && largest >= (totalIncome + totalExpenses) * LARGE_ADJUSTMENT_SHARE
}

export interface AccountBalance {
  name: string
  before: number
  now: number
}

/**
 * @function accountsChangedSinceClosing
 * @description Las cuentas cuyo saldo calculado ha cambiado desde el cierre (3.18.2), con la diferencia. El
 *              dinero real viene relleno con el de entonces: si no se revisa, el ajuste nuevo anula lo que
 *              se apuntó después.
 */
export function accountsChangedSinceClosing(accounts: AccountBalance[]): (AccountBalance & { change: number })[] {
  return accounts
    .map((account) => ({ ...account, change: subtractMoney(account.now, account.before) }))
    .filter((account) => !isZeroMoney(account.change))
}
