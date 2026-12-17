/**
 * @file components/monthly-report-modal.tsx
 * @description Este archivo define el componente `MonthlyReportModal`, un modal utilizado
 *              para "cerrar" un mes financiero. Permite al usuario introducir el dinero real
 *              disponible para cada persona y calcula los ajustes necesarios, generando
 *              transacciones de ajuste si hay diferencias.
 *              En los meses con cuenta compartida (v3.0.0) pide el dinero de la cuenta de cada uno y
 *              el SALDO de la compartida, que se compara con lo acumulado en ella hasta ese mes; su
 *              ajuste es compartido, a medias.
 *              Es un Client Component (`"use client"`) debido al uso de estados y efectos.
 */

"use client"

import type React from "react"
import { useEffect, useRef, useState, useMemo } from "react"
import type { MonthlyReport, Transaction } from "@/types"
import { Modal } from "@/components/ui/modal" // Componente base del modal.
import { Button } from "@/components/ui/button" // Componente de botón.
import { Label } from "@/components/ui/label" // Componente de etiqueta para inputs.
import { formatCurrency, formatMonthYear, getLastDateOfMonth } from "@/lib/utils" // Utilidades de formato y fecha.
import { isZeroMoney, subtractMoney } from "@/lib/money" // Aritmética monetaria exacta.
import { AmountInput } from "@/components/ui/amount-input" // Input de importe que impide un tercer decimal.
import { useCalculations } from "@/hooks/use-calculations" // Hook para cálculos financieros.
import { shouldShowPerson2 } from "@/lib/single-mode" // Visibilidad de la Persona 2 en modo individual.
import { isClosingAdjustment } from "@/lib/aggregations" // Ajustes de un cierre anterior.
import { sharedBalanceUntil } from "@/lib/shared-account" // Saldo calculado de la compartida.
import { AlertTriangle, CheckCircle, Plus, Minus } from "lucide-react" // Iconos.

/**
 * @interface MonthlyReportModalProps
 * @description Define las propiedades que acepta el componente `MonthlyReportModal`.
 * @property {boolean} isOpen - Controla la visibilidad del modal.
 * @property {() => void} onClose - Función para cerrar el modal.
 * @property {(reportBaseData: Omit<MonthlyReport, "id" | "createdAt" | "transactions">, adjustmentTransactions: Omit<Transaction, "id" | "createdAt">[]) => void} onSave - Función que se llama al guardar el informe. Recibe los datos base del informe y las transacciones de ajuste a crear.
 * @property {number} month - El mes para el que se está generando/actualizando el informe.
 * @property {number} year - El año para el que se está generando/actualizando el informe.
 * @property {Transaction[]} transactions - Las transacciones del mes y año actuales.
 * @property {string} person1Name - Nombre de la Persona 1.
 * @property {string} person2Name - Nombre de la Persona 2.
 * @property {MonthlyReport} [existingReport] - Objeto de informe mensual existente si se está actualizando uno.
 * @property {boolean} [singleMode] - Modo individual: solo se pide el dinero real de la Persona 1.
 * @property {Transaction[]} [allTransactions] - Todas las transacciones: con ellas se calcula lo acumulado
 *           en la cuenta compartida hasta el mes que se cierra.
 * @property {MonthlyReport[]} [laterSharedReports] - Cierres posteriores con compartida que aún se pueden
 *           actualizar: si cambia este, hay que actualizarlos también (ver `laterSharedClosings`).
 */
interface MonthlyReportModalProps {
  isOpen: boolean
  onClose: () => void
  onSave: (
    reportBaseData: Omit<MonthlyReport, "id" | "createdAt" | "transactions">,
    adjustmentTransactions: Omit<Transaction, "id" | "createdAt">[],
  ) => void
  month: number
  year: number
  transactions: Transaction[]
  person1Name: string
  person2Name: string
  existingReport?: MonthlyReport
  singleMode?: boolean
  allTransactions?: Transaction[]
  laterSharedReports?: MonthlyReport[]
  /** Tour: los importes empiezan a 0 en vez de vacíos, para que se vean los ajustes que explica. */
  startAtZero?: boolean
}

/** Un ajuste así de grande suele ser un importe mal escrito o algo sin apuntar (3.19.0). */
const LARGE_ADJUSTMENT = 200
/** Y que además pase de esta parte de lo que se ha movido en el mes. */
const LARGE_ADJUSTMENT_SHARE = 0.2

/**
 * @function MonthlyReportModal
 * @description Componente modal para cerrar un mes financiero y generar un informe.
 *              Permite al usuario introducir el dinero real y calcula los ajustes necesarios.
 * @param {MonthlyReportModalProps} props - Propiedades del componente.
 * @returns {JSX.Element} El componente modal.
 */
export function MonthlyReportModal({
  isOpen,
  onClose,
  onSave,
  month,
  year,
  transactions,
  person1Name,
  person2Name,
  existingReport,
  singleMode,
  allTransactions,
  laterSharedReports = [],
  startAtZero = false,
}: MonthlyReportModalProps) {
  // Dinero real de cada cuenta. `null` es sin escribir (3.19.0): un cierre nuevo empieza vacío, porque
  // dejarlo a 0 sin querer anulaba el mes entero con los ajustes.
  const [person1Typed, setPerson1RealMoney] = useState<number | null>(null)
  const [person2Typed, setPerson2RealMoney] = useState<number | null>(null)
  // Saldo real de la cuenta compartida (solo en meses con aportaciones).
  const [sharedTyped, setSharedRealMoney] = useState<number | null>(null)
  const startsEmpty = !existingReport && !startAtZero
  const person1RealMoney = person1Typed ?? 0
  const person2RealMoney = person2Typed ?? 0
  const sharedRealMoney = sharedTyped ?? 0
  // Estado para controlar si el formulario está en proceso de envío.
  const [isSubmitting, setIsSubmitting] = useState(false)
  // Al actualizar un mes que ha cambiado desde su cierre: si se ha confirmado el dinero real.
  const [isRealMoneyChecked, setIsRealMoneyChecked] = useState(false)

  // Balances calculados SIN los ajustes de un cierre anterior: al guardar, esos ajustes se
  // sustituyen por los nuevos (no se suman), así que el cálculo parte del mes "antes de ajustes".
  const transactionsBeforeAdjustments = useMemo(
    () => transactions.filter((t) => !isClosingAdjustment(t)),
    [transactions],
  )
  const calculations = useCalculations(transactionsBeforeAdjustments)
  // El mes tal como se cerró (la copia que guarda el informe), para saber si ha cambiado desde entonces.
  const closedTransactions = useMemo(
    () => (existingReport?.transactions ?? []).filter((t) => !isClosingAdjustment(t)),
    [existingReport],
  )
  const closedCalculations = useCalculations(closedTransactions)

  /**
   * `useEffect` para inicializar los estados del dinero real cuando el modal se abre
   * o cuando se proporciona un informe existente (para edición).
   */
  // Solo al abrir (3.19.0): si llega un cambio de la pareja con la ventana abierta, el informe es otro
  // objeto y volver a rellenar borraría lo que se está escribiendo.
  const filledForRef = useRef<string | null>(null)
  useEffect(() => {
    const opening = isOpen ? `${year}-${month}` : null
    if (opening === filledForRef.current) return
    filledForRef.current = opening
    if (isOpen) {
      if (existingReport) {
        // Si hay un informe existente, precarga los valores de dinero real.
        setPerson1RealMoney(existingReport.person1RealMoney)
        setPerson2RealMoney(existingReport.person2RealMoney)
        setSharedRealMoney(existingReport.sharedRealMoney ?? 0)
      } else {
        // Si es un nuevo informe, sin escribir (en el tour, a cero).
        const initial = startAtZero ? 0 : null
        setPerson1RealMoney(initial)
        setPerson2RealMoney(initial)
        setSharedRealMoney(initial)
      }
      setIsRealMoneyChecked(false)
      setIsSubmitting(false) // Asegura que el estado de envío esté en falso al abrir.
    }
  }, [isOpen, existingReport, month, year, startAtZero])

  // Cuenta compartida: el mes la usa si tiene alguna aportación. Entonces lo que se compara con el
  // dinero real de cada persona es su CUENTA (su balance menos su parte en la compartida), y la
  // compartida se compara por SALDO con lo acumulado en ella hasta este mes (sin los ajustes de
  // este cierre, que se sustituyen).
  const usesShared = calculations.accounts.usesShared
  const sharedExpected = useMemo(
    () => (usesShared ? sharedBalanceUntil(allTransactions ?? transactions, month, year) : null),
    [usesShared, allTransactions, transactions, month, year],
  )

  // Lo calculado para cada persona: su balance del mes o, con compartida, su cuenta.
  const person1CalculatedBalance = usesShared ? calculations.accounts.person1Account : calculations.person1Balance
  const person2CalculatedBalance = usesShared ? calculations.accounts.person2Account : calculations.person2Balance

  // En modo individual la Persona 2 solo aparece si tiene movimientos este mes (datos de la etapa
  // en pareja). Si no aparece, su dinero real es su balance calculado (0): ajuste nulo, sin
  // transacción de ajuste.
  const showPerson2 = shouldShowPerson2(singleMode, calculations.person2Income, calculations.person2Expenses)
  const effectivePerson2RealMoney = showPerson2 ? person2RealMoney : person2CalculatedBalance

  // Cuentas que han cambiado desde el cierre (3.18.2). El dinero real viene relleno con el de entonces: si
  // no se revisa, el ajuste nuevo anula lo que se apuntó después.
  const closedUsesShared = closedCalculations.accounts.usesShared
  const changedSinceClosing =
    closedTransactions.length === 0
      ? []
      : [
          {
            name: person1Name,
            before: closedUsesShared ? closedCalculations.accounts.person1Account : closedCalculations.person1Balance,
            now: person1CalculatedBalance,
          },
          ...(showPerson2
            ? [
                {
                  name: person2Name,
                  before: closedUsesShared ? closedCalculations.accounts.person2Account : closedCalculations.person2Balance,
                  now: person2CalculatedBalance,
                },
              ]
            : []),
          ...(usesShared || closedUsesShared
            ? [{ name: "Compartida", before: closedCalculations.accounts.shared, now: calculations.accounts.shared }]
            : []),
        ]
          .map((account) => ({ ...account, change: subtractMoney(account.now, account.before) }))
          .filter((account) => !isZeroMoney(account.change))
  const needsRealMoneyCheck = changedSinceClosing.length > 0

  // Ajustes calculados: diferencia entre el dinero real y el balance calculado.
  // Resta exacta: el operador nativo daría p.ej. 234.56999999999994 y ese valor acaba
  // persistido como `amount` de la transaccion de ajuste.
  const person1Adjustment = subtractMoney(person1RealMoney, person1CalculatedBalance)
  const person2Adjustment = subtractMoney(effectivePerson2RealMoney, person2CalculatedBalance)
  const sharedAdjustment = sharedExpected ? subtractMoney(sharedRealMoney, sharedExpected.shared) : 0
  // Hasta que no está todo escrito, los ajustes no significan nada.
  const isRealMoneyComplete =
    person1Typed !== null && (!showPerson2 || person2Typed !== null) && (!usesShared || sharedTyped !== null)
  const hasAnyAdjustment =
    isRealMoneyComplete &&
    (!isZeroMoney(person1Adjustment) || !isZeroMoney(person2Adjustment) || !isZeroMoney(sharedAdjustment))
  const largestAdjustment = Math.max(Math.abs(person1Adjustment), Math.abs(person2Adjustment), Math.abs(sharedAdjustment))
  const isLargeAdjustment =
    hasAnyAdjustment &&
    !startAtZero &&
    largestAdjustment >= LARGE_ADJUSTMENT &&
    largestAdjustment >= (calculations.totalIncome + calculations.totalExpenses) * LARGE_ADJUSTMENT_SHARE

  /**
   * @function createAdjustmentTransactions
   * @description Función auxiliar para crear las transacciones de ajuste basadas en los cálculos.
   *              Estas transacciones se añadirán al sistema para equilibrar los balances.
   * @returns {Omit<Transaction, "id" | "createdAt">[]} Un array de transacciones de ajuste (sin ID ni fecha de creación).
   */
  const createAdjustmentTransactions = (): Omit<Transaction, "id" | "createdAt">[] => {
    const adjustmentTransactionsArray: Omit<Transaction, "id" | "createdAt">[] = []
    // Las transacciones de ajuste se fechan el último día del mes que se cierra.
    const adjustmentDate = getLastDateOfMonth(month, year)

    // Si el ajuste de la Persona 1 es significativo (mayor o igual a 0.01), crea una transacción de ajuste.
    if (!isZeroMoney(person1Adjustment)) {
      adjustmentTransactionsArray.push({
        type: person1Adjustment > 0 ? "income" : "expense", // Si el ajuste es positivo, es un ingreso; si es negativo, un gasto.
        category: person1Adjustment > 0 ? "income" : "variable", // Categoría según el tipo de ajuste.
        name: `Ajuste ${person1Name} - Cierre ${formatMonthYear(month, year)}`, // Nombre descriptivo.
        amount: Math.abs(person1Adjustment), // Cantidad absoluta del ajuste.
        owner: "person1", // Atribuido a la Persona 1.
        person1Percentage: 100, // 100% para Persona 1.
        person2Percentage: 0, // 0% para Persona 2.
        nonComputable: false, // Un ajuste de cierre siempre computa.
        paid: true, // Apunte contable: nunca queda pendiente de pagar.
        closingAdjustment: true,
        date: adjustmentDate, // Fecha de la transacción de ajuste.
      })
    }

    // Si el ajuste de la Persona 2 es significativo, crea una transacción de ajuste.
    if (!isZeroMoney(person2Adjustment)) {
      adjustmentTransactionsArray.push({
        type: person2Adjustment > 0 ? "income" : "expense",
        category: person2Adjustment > 0 ? "income" : "variable",
        name: `Ajuste ${person2Name} - Cierre ${formatMonthYear(month, year)}`,
        amount: Math.abs(person2Adjustment),
        owner: "person2",
        person1Percentage: 0,
        person2Percentage: 100,
        nonComputable: false, // Un ajuste de cierre siempre computa.
        paid: true, // Apunte contable: nunca queda pendiente de pagar.
        closingAdjustment: true,
        date: adjustmentDate,
      })
    }

    // Ajuste de la compartida: compartido a medias, así que cae en la cuenta compartida.
    if (!isZeroMoney(sharedAdjustment)) {
      adjustmentTransactionsArray.push({
        type: sharedAdjustment > 0 ? "income" : "expense",
        category: sharedAdjustment > 0 ? "income" : "variable",
        name: `Ajuste Compartida - Cierre ${formatMonthYear(month, year)}`,
        amount: Math.abs(sharedAdjustment),
        owner: "both",
        person1Percentage: 50,
        person2Percentage: 50,
        nonComputable: false, // Un ajuste de cierre siempre computa.
        paid: true, // Apunte contable: nunca queda pendiente de pagar.
        closingAdjustment: true,
        date: adjustmentDate,
      })
    }
    return adjustmentTransactionsArray
  }

  /**
   * @function handleSubmitForm
   * @description Manejador del evento de envío del formulario.
   *              Recopila los datos del informe y las transacciones de ajuste,
   *              y llama a la función `onSave` proporcionada por el padre.
   * @param {React.FormEvent} e - El evento de formulario.
   * @returns {void}
   */
  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault() // Previene el comportamiento por defecto del formulario (recarga de página).
    setIsSubmitting(true) // Establece el estado de envío a true para deshabilitar el botón.

    // Prepara los datos base del informe, excluyendo propiedades que se generarán o calcularán en el hook.
    const reportBaseData: Omit<MonthlyReport, "id" | "createdAt" | "transactions"> = {
      month,
      year,
      person1RealMoney,
      person2RealMoney: effectivePerson2RealMoney,
      person1Adjustment,
      person2Adjustment,
      totalIncome: calculations.totalIncome,
      totalExpenses: calculations.totalExpenses,
      person1Income: calculations.person1Income,
      person2Income: calculations.person2Income,
      person1Expenses: calculations.person1Expenses,
      person2Expenses: calculations.person2Expenses,
      // Solo en meses con cuenta compartida (los demás informes quedan como siempre).
      ...(usesShared && { sharedRealMoney, sharedAdjustment }),
    }

    // Genera las transacciones de ajuste.
    const adjustmentTransactionsToCreate = createAdjustmentTransactions()

    try {
      // Llama a la función `onSave` del componente padre, pasando los datos del informe
      // y las transacciones de ajuste.
      onSave(reportBaseData, adjustmentTransactionsToCreate)
    } catch (error) {
      console.error("Error in handleSubmitForm (MonthlyReportModal):", error)
      setIsSubmitting(false) // Si hay un error, permite reintentar.
    }
  }

  /**
   * `useMemo` para previsualizar las transacciones de ajuste.
   * Se recalcula solo cuando las dependencias relacionadas con los ajustes cambian.
   */
  const previewAdjustmentTransactions = useMemo(() => {
    return isRealMoneyComplete ? createAdjustmentTransactions() : []
  }, [
    isRealMoneyComplete,
    person1RealMoney,
    effectivePerson2RealMoney,
    person1CalculatedBalance,
    person2CalculatedBalance,
    sharedAdjustment,
    month,
    year,
    person1Name,
    person2Name,
  ])

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      // El título del modal cambia si se está actualizando un informe existente.
      title={
        existingReport
          ? `Actualizar informe de ${formatMonthYear(month, year)}`
          : `Cerrar mes de ${formatMonthYear(month, year)}`
      }
      size="lg" // Tamaño del modal.
      hasUnsavedChanges={
        !startAtZero &&
        (person1Typed !== (existingReport?.person1RealMoney ?? null) ||
          person2Typed !== (existingReport?.person2RealMoney ?? null) ||
          sharedTyped !== (existingReport ? (existingReport.sharedRealMoney ?? 0) : null))
      }
    >
      <form onSubmit={handleSubmitForm} className="p-6 space-y-6">
        {/* Mensaje de advertencia si ya existe un informe para este mes */}
        {existingReport && (
          <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5" />
              <div>
                <h3 className="font-medium text-amber-600">Informe existente</h3>
                <p className="text-sm text-amber-600 mt-1">
                  Ya existe un informe para este mes. Al continuar, se actualizará y sus transacciones de ajuste
                  se sustituirán por las nuevas.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Cierres encadenados: el saldo de la compartida arrastra los ajustes de este cierre */}
        {usesShared && laterSharedReports.length > 0 && (
          <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5" />
              <div>
                <h3 className="font-medium text-amber-600">Hay cierres posteriores</h3>
                <p className="text-sm text-amber-600 mt-1">
                  El saldo de la compartida de los meses siguientes parte de este cierre. Si{" "}
                  {existingReport ? "cambias el" : "sale algún"} ajuste de la compartida, actualiza después, en orden,
                  también{" "}
                  {laterSharedReports.map((r) => formatMonthYear(r.month, r.year)).join(", ")}.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Sección de resumen del mes (antes de ajustes) */}
        <div className="bg-muted rounded-2xl p-4">
          <h3 className="font-semibold text-foreground mb-4">Resumen del mes (antes de ajustes)</h3>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-muted-foreground">Ingresos totales:</p>
              <p className="font-medium text-green-600">{formatCurrency(calculations.totalIncome)}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Gastos totales:</p>
              <p className="font-medium text-red-600">{formatCurrency(calculations.totalExpenses)}</p>
            </div>
            <div>
              <p className="text-muted-foreground">
                {usesShared ? "Cuenta" : "Balance"} {person1Name}:
              </p>
              <p className={`font-medium ${person1CalculatedBalance >= 0 ? "text-green-600" : "text-red-600"}`}>
                {formatCurrency(person1CalculatedBalance)}
              </p>
            </div>
            {showPerson2 && (
              <div>
                <p className="text-muted-foreground">
                  {usesShared ? "Cuenta" : "Balance"} {person2Name}:
                </p>
                <p className={`font-medium ${person2CalculatedBalance >= 0 ? "text-green-600" : "text-red-600"}`}>
                  {formatCurrency(person2CalculatedBalance)}
                </p>
              </div>
            )}
            {sharedExpected && (
              <div className="col-span-2">
                <p className="text-muted-foreground">Compartida (saldo calculado):</p>
                <p className={`font-medium ${sharedExpected.shared >= 0 ? "text-green-600" : "text-red-600"}`}>
                  {formatCurrency(sharedExpected.shared)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {person1Name} {formatCurrency(sharedExpected.sharedPerson1)} · {person2Name}{" "}
                  {formatCurrency(sharedExpected.sharedPerson2)} · este mes{" "}
                  {formatCurrency(calculations.accounts.shared)}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Sección para introducir el dinero real disponible */}
        <div data-tour="close-real-money" className="space-y-4">
          <h3 className="font-semibold text-foreground">Dinero real disponible al final del mes</h3>
          {usesShared && (
            <p className="text-sm text-muted-foreground">
              En la cuenta de cada uno, lo que le queda de este mes. En la compartida, el saldo que hay ahora
              en el banco: lo que sobró otros meses sigue ahí.
            </p>
          )}
          {/* 3.14.2: el acumulado vuelve a sumar los no computables, así que aquí no se cuentan. */}
          {calculations.nonComputableExpenses > 0 && (
            <p className="text-sm text-muted-foreground">
              En la cuenta de cada uno, sin contar lo apartado este mes como gasto no computable ({formatCurrency(calculations.nonComputableExpenses)}
              ): la app ya lo suma aparte al total acumulado.
            </p>
          )}
          <div
            className={`grid gap-4 ${
              // Con tres campos, alineados por abajo: la etiqueta de la compartida ocupa dos líneas.
              usesShared ? "grid-cols-1 sm:grid-cols-3 sm:items-end" : showPerson2 ? "grid-cols-2" : "grid-cols-1"
            }`}
          >
            <div>
              <Label htmlFor="person1Money">{person1Name} (€)</Label>
              <AmountInput
                allowNegative
                id="person1Money"
                value={person1RealMoney}
                onValueChange={setPerson1RealMoney}
                emptyWhenZero={startsEmpty}
                placeholder="0,00"
                required
                disabled={isSubmitting} // Deshabilita el input mientras se envía el formulario.
              />
            </div>
            {showPerson2 && (
              <div>
                <Label htmlFor="person2Money">{person2Name} (€)</Label>
                <AmountInput
                  allowNegative
                  id="person2Money"
                  value={person2RealMoney}
                  onValueChange={setPerson2RealMoney}
                  emptyWhenZero={startsEmpty}
                  placeholder="0,00"
                  required
                  disabled={isSubmitting}
                />
              </div>
            )}
            {usesShared && (
              <div>
                <Label htmlFor="sharedMoney">Compartida: saldo en el banco (€)</Label>
                <AmountInput
                  allowNegative
                  id="sharedMoney"
                  value={sharedRealMoney}
                  onValueChange={setSharedRealMoney}
                  emptyWhenZero={startsEmpty}
                  placeholder="0,00"
                  required
                  disabled={isSubmitting}
                />
              </div>
            )}
          </div>
        </div>

        {/* El mes ha cambiado desde su cierre: hay que revisar el dinero real antes de guardar */}
        {needsRealMoneyCheck && (
          <div className="bg-amber-50 border border-amber-100 rounded-2xl p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
              <div className="space-y-2 text-sm text-amber-600">
                <h3 className="font-medium text-base">El mes ha cambiado desde que lo cerraste</h3>
                <ul className="space-y-1">
                  {changedSinceClosing.map((account) => (
                    <li key={account.name}>
                      {account.name}: {account.change > 0 ? "+" : ""}
                      {formatCurrency(account.change)}
                    </li>
                  ))}
                </ul>
                <p>
                  Arriba está el dinero real de entonces. Si ese movimiento se hizo después del cierre, súmalo o réstalo;
                  si ya estaba descontado, déjalo igual.
                </p>
                <label className="flex items-start gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0"
                    checked={isRealMoneyChecked}
                    onChange={(e) => setIsRealMoneyChecked(e.target.checked)}
                    disabled={isSubmitting}
                  />
                  He revisado el dinero real
                </label>
              </div>
            </div>
          </div>
        )}

        {/* Ajuste muy grande: casi siempre es un importe mal escrito o algo sin apuntar */}
        {isLargeAdjustment && !needsRealMoneyCheck && (
          <div className="flex items-start gap-3 bg-amber-50 border border-amber-100 rounded-2xl p-4">
            <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
            <p role="status" className="text-sm text-amber-600">
              Hay un ajuste de {formatCurrency(largestAdjustment)}, mucho para lo que se ha movido este mes. Comprueba que el
              dinero real está bien escrito y que no falta nada por apuntar.
            </p>
          </div>
        )}

        {/* Sección de ajustes calculados y previsualización de transacciones de ajuste */}
        {/* Solo se muestra si hay ajustes significativos para alguna de las personas. */}
        {hasAnyAdjustment && (
          <div className="bg-secondary/10 rounded-2xl p-4">
            <h3 className="font-semibold text-foreground mb-4">Ajustes calculados</h3>
            {/* El tour resalta solo las cifras: la caja entera no cabe en el móvil con el tooltip. */}
            <div data-tour="close-adjustments" className="grid grid-cols-2 gap-4 text-sm mb-4">
              <div>
                <p className="text-muted-foreground">Ajuste {person1Name}:</p>
                <p className={`font-medium ${person1Adjustment >= 0 ? "text-green-600" : "text-red-600"}`}>
                  {formatCurrency(person1Adjustment)}
                </p>
              </div>
              {showPerson2 && (
                <div>
                  <p className="text-muted-foreground">Ajuste {person2Name}:</p>
                  <p className={`font-medium ${person2Adjustment >= 0 ? "text-green-600" : "text-red-600"}`}>
                    {formatCurrency(person2Adjustment)}
                  </p>
                </div>
              )}
              {usesShared && (
                <div>
                  <p className="text-muted-foreground">Ajuste Compartida (a medias):</p>
                  <p className={`font-medium ${sharedAdjustment >= 0 ? "text-green-600" : "text-red-600"}`}>
                    {formatCurrency(sharedAdjustment)}
                  </p>
                </div>
              )}
            </div>
            {/* Muestra la lista de transacciones de ajuste si hay alguna. */}
            {previewAdjustmentTransactions.length > 0 && (
              <div className="border-t pt-4">
                <h4 className="font-medium text-foreground mb-3">
                  Transacciones de ajuste que se crearán ({previewAdjustmentTransactions.length}):
                </h4>
                <div className="space-y-2">
                  {previewAdjustmentTransactions.map((transaction, index) => (
                    <div key={index} className="flex items-center justify-between bg-card rounded-2xl p-3 border">
                      <div className="flex items-center gap-3">
                        {/* Icono de ajuste (Plus para ingreso, Minus para gasto) */}
                        <div
                          className={`p-1 rounded-full ${transaction.type === "income" ? "bg-green-100" : "bg-red-100"}`}
                        >
                          {transaction.type === "income" ? (
                            <Plus className="h-4 w-4 text-green-600" />
                          ) : (
                            <Minus className="h-4 w-4 text-red-600" />
                          )}
                        </div>
                        <div>
                          <p className="font-medium text-foreground">{transaction.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {transaction.type === "income" ? "Ingreso" : "Gasto"} -{" "}
                            {transaction.owner === "both"
                              ? "Compartida"
                              : transaction.owner === "person1"
                                ? person1Name
                                : person2Name}
                          </p>
                        </div>
                      </div>
                      <div
                        className={`font-semibold ${transaction.type === "income" ? "text-green-600" : "text-red-600"}`}
                      >
                        {transaction.type === "income" ? "+" : "-"}
                        {formatCurrency(transaction.amount)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {/* Botones de acción del formulario */}
        <div className="flex justify-end gap-3 pt-4 border-t">
          <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
            Cancelar
          </Button>
          <Button type="submit" disabled={isSubmitting || (needsRealMoneyCheck && !isRealMoneyChecked)}>
            {isSubmitting ? (
              // Muestra un spinner y texto de "Cargando..." mientras se envía.
              <div className="flex items-center gap-2">
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary-foreground"></div>
                {existingReport ? "Actualizando..." : "Generando..."}
              </div>
            ) : (
              // Muestra el texto y el icono normales cuando no se está enviando.
              <div className="flex items-center gap-2">
                <CheckCircle className="h-4 w-4" />
                {existingReport ? "Actualizar Informe" : "Generar Informe"}
                {/* Muestra un contador de ajustes si se van a crear. */}
                {previewAdjustmentTransactions.length > 0 && (
                  <span className="bg-primary/20 px-2 py-1 rounded text-xs">
                    +{previewAdjustmentTransactions.length} ajuste{previewAdjustmentTransactions.length > 1 ? "s" : ""}
                  </span>
                )}
              </div>
            )}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
