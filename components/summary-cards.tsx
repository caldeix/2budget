/**
 * @file components/summary-cards.tsx
 * @description Este archivo define el componente `SummaryCards`, que muestra
 *              un resumen visual de los ingresos, gastos y balances del mes seleccionado.
 *              Incluye tarjetas individuales para el balance total, ingresos, gastos y balance individual.
 *              Es un Client Component (`"use client"`) porque no tiene lógica de servidor.
 */

"use client"

import { useRef, useState } from "react"
import { cn, formatCurrency, formatMonthYear } from "@/lib/utils" // Utilidades para formatear moneda y fecha.
import { shouldShowPerson2 } from "@/lib/single-mode" // Visibilidad de la Persona 2 en modo individual.
import { TrendingUp, TrendingDown, DollarSign, Users, ChevronDown } from "lucide-react" // Iconos.
import type { TodayFigures } from "@/hooks/use-calculations" // Cifras "a día de hoy".
import type { AccountSplit } from "@/lib/shared-account" // Reparto entre la cuenta de cada uno y la compartida.

/**
 * @interface SummaryCardsProps
 * @description Define las propiedades que acepta el componente `SummaryCards`.
 * @property {number} totalIncome - Suma total de ingresos del mes.
 * @property {number} totalExpenses - Suma total de gastos del mes.
 * @property {number} balance - Balance total del mes (ingresos - gastos).
 * @property {number} person1Income - Ingresos de la Persona 1.
 * @property {number} person2Income - Ingresos de la Persona 2.
 * @property {number} person1Expenses - Gastos de la Persona 1.
 * @property {number} person2Expenses - Gastos de la Persona 2.
 * @property {number} person1Balance - Balance de la Persona 1.
 * @property {number} person2Balance - Balance de la Persona 2.
 * @property {string} person1Name - Nombre de la Persona 1.
 * @property {string} person2Name - Nombre de la Persona 2.
 * @property {number} selectedMonth - El mes actualmente seleccionado para el resumen.
 * @property {number} selectedYear - El año actualmente seleccionado para el resumen.
 * @property {boolean} [singleMode] - Modo individual: oculta el desglose por persona si la Persona 2 no tiene cifras.
 * @property {AccountSplit} [accounts] - Reparto entre cuentas del mes (Previsto). Si el mes usa la cuenta
 *           compartida, el balance individual muestra la cuenta de cada uno y una fila "Compartida".
 * @property {TodayFigures} today - Gastos y balances solo con lo ya pagado ("Hoy").
 * @property {boolean} showToday - Si se muestran las dos cifras ("Hoy" y "Previsto"); si no, solo la prevista.
 */
interface SummaryCardsProps {
  totalIncome: number
  totalExpenses: number
  balance: number
  person1Income: number
  person2Income: number
  person1Expenses: number
  person2Expenses: number
  person1Balance: number
  person2Balance: number
  person1Name: string
  person2Name: string
  selectedMonth: number
  selectedYear: number
  nonComputableExpenses: number
  singleMode?: boolean
  accounts?: AccountSplit
  today: TodayFigures
  showToday: boolean
}

/** Color de un balance: verde si es positivo o cero, rojo si es negativo. */
const balanceColor = (value: number) => (value >= 0 ? "text-green-600" : "text-red-600")

/**
 * @function TodayLine
 * @description Línea pequeña bajo la cifra grande de una tarjeta con su valor "a día de hoy".
 */
function TodayLine({ value, className }: { value: number; className?: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      Hoy: <span className={`font-medium ${className ?? "text-foreground"}`}>{formatCurrency(value)}</span>
    </p>
  )
}

/**
 * @function TodaySpacer
 * @description Hueco invisible del alto de la línea "Hoy", para las tarjetas que no la tienen:
 *              así las filas de todas las tarjetas quedan a la misma altura en PC.
 */
function TodaySpacer() {
  return (
    <p aria-hidden className="hidden md:block text-xs invisible">
      Hoy
    </p>
  )
}

/** Una fila de cifras por persona (ver `PersonFigures`). */
interface PersonRow {
  name: string
  today: number
  expected: number
  detail?: string
  /** Líneas de "de dónde sale" la cifra prevista, que se abren al pulsar el nombre. */
  breakdown?: string[]
}

/**
 * Margen de las filas de una tarjeta. Con "Hoy", las tarjetas sin la cabecera "Hoy / Previsto"
 * dejan su hueco en PC (16 px de margen + 20 px de cabecera) para alinear las filas.
 */
const rowsMargin = (showToday: boolean) => (showToday ? "mt-4 md:mt-9" : "mt-4")

/**
 * @function PersonFigures
 * @description Cifras por persona. Con `showToday`, dos columnas ("Hoy" y "Previsto");
 *              si no, una sola, como siempre. Cada fila puede llevar debajo una línea pequeña
 *              (`detail`), p. ej. el total de la persona o el reparto de la compartida, y un
 *              desglose (`breakdown`) que se abre al pulsar su nombre.
 */
function PersonFigures({
  rows,
  showToday,
  colored = false,
}: {
  rows: PersonRow[]
  showToday: boolean
  colored?: boolean
}) {
  const color = (value: number) => (colored ? balanceColor(value) : "text-foreground")
  const [openRow, setOpenRow] = useState<number | null>(null)

  // Nombre de la fila: con desglose, es un botón que lo abre y lo cierra.
  const rowName = (row: PersonRow, i: number, suffix = "") =>
    row.breakdown ? (
      <button
        type="button"
        onClick={() => setOpenRow(openRow === i ? null : i)}
        aria-expanded={openRow === i}
        className="inline-flex items-center gap-1 text-left text-muted-foreground hover:text-foreground truncate"
      >
        {row.name}
        {suffix}
        <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", openRow === i && "rotate-180")} />
      </button>
    ) : (
      <span className="text-muted-foreground truncate">
        {row.name}
        {suffix}
      </span>
    )

  const breakdown = (row: PersonRow, i: number, className = "") =>
    openRow === i &&
    row.breakdown && (
      <div className={cn("rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground space-y-0.5", className)}>
        {row.breakdown.map((line, j) => (
          <p key={j}>{line}</p>
        ))}
      </div>
    )

  if (!showToday) {
    return (
      <div className="mt-4 space-y-1">
        {rows.map((row, i) => (
          <div key={i}>
            <div className="flex justify-between text-sm">
              {rowName(row, i, ":")}
              <span className={`font-medium ${color(row.expected)}`}>{formatCurrency(row.expected)}</span>
            </div>
            {row.detail && <p className="text-xs text-muted-foreground truncate">{row.detail}</p>}
            {breakdown(row, i, "mt-1")}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="mt-4 grid grid-cols-[1fr_auto_auto] gap-x-2 gap-y-1 text-sm tabular-nums">
      <span />
      <span className="text-right text-xs text-muted-foreground">Hoy</span>
      <span className="text-right text-xs text-muted-foreground">Previsto</span>
      {rows.map((row, i) => (
        <div key={i} className="contents">
          {rowName(row, i)}
          <span className={`text-right font-medium ${color(row.today)}`}>{formatCurrency(row.today)}</span>
          <span className={`text-right font-medium ${color(row.expected)}`}>{formatCurrency(row.expected)}</span>
          {row.detail && <span className="col-span-3 -mt-1 text-xs text-muted-foreground truncate">{row.detail}</span>}
          {breakdown(row, i, "col-span-3")}
        </div>
      ))}
    </div>
  )
}

/**
 * @function SummaryCards
 * @description Componente React que muestra un conjunto de tarjetas de resumen financiero.
 *              Adapta el título del resumen para vistas de escritorio y móvil.
 * @param {SummaryCardsProps} props - Propiedades del componente.
 * @returns {JSX.Element} Un contenedor con las tarjetas de resumen.
 */
export function SummaryCards({
  totalIncome,
  totalExpenses,
  balance,
  person1Income,
  person2Income,
  person1Expenses,
  person2Expenses,
  person1Balance,
  person2Balance,
  person1Name,
  person2Name,
  selectedMonth,
  selectedYear,
  nonComputableExpenses,
  singleMode,
  accounts,
  today,
  showToday,
}: SummaryCardsProps) {
  // En modo individual, el desglose por persona sobra salvo que la Persona 2 tenga cifras este mes.
  const showPerson2 = shouldShowPerson2(singleMode, person2Income, person2Expenses)
  // Sin desglose por persona, Ingresos y Gastos van juntos en una tarjeta partida en horizontal.
  const cardCount = showPerson2 ? 4 : 2
  // Sin desglose por persona (modo individual), Balance lleva la tabla "Hoy | Previsto" con una
  // sola fila, en lugar de la línea "Hoy": así se ve qué es cada cifra.
  const singleToday = showToday && !showPerson2
  // Cuenta compartida (v3.0.0): cada persona muestra su cuenta (lo que tiene en su banco) con su
  // total debajo, y una tercera fila muestra la compartida y de quién es lo que hay en ella.
  const usesShared = Boolean(accounts?.usesShared)
  // Al pulsar cada fila se ve de dónde sale su cifra prevista (3.1.0): es fácil confundir la cuenta
  // de cada uno, su total y la compartida (p. ej. repartir a medias la cuenta en vez de la compartida).
  const money = formatCurrency
  // Una cifra negativa que se resta va entre paréntesis: "− (-50 €)" y no "− -50 €".
  const subtrahend = (value: number) => (value < 0 ? `(${money(value)})` : money(value))
  const totalLine = (income: number, expenses: number, total: number) =>
    `Ingresos ${money(income)} − gastos ${money(expenses)} = total previsto ${money(total)}`
  const individualRows: PersonRow[] =
    usesShared && accounts
      ? [
          {
            name: person1Name,
            today: today.accounts.person1Account,
            expected: accounts.person1Account,
            detail: `Total previsto: ${money(person1Balance)}`,
            breakdown: [
              totalLine(person1Income, person1Expenses, person1Balance),
              `Total previsto ${money(person1Balance)} − su parte en la compartida ${subtrahend(accounts.sharedPerson1)} = cuenta ${money(accounts.person1Account)}`,
            ],
          },
          {
            name: person2Name,
            today: today.accounts.person2Account,
            expected: accounts.person2Account,
            detail: `Total previsto: ${money(person2Balance)}`,
            breakdown: [
              totalLine(person2Income, person2Expenses, person2Balance),
              `Total previsto ${money(person2Balance)} − su parte en la compartida ${subtrahend(accounts.sharedPerson2)} = cuenta ${money(accounts.person2Account)}`,
            ],
          },
          {
            name: "Compartida",
            today: today.accounts.shared,
            expected: accounts.shared,
            detail: `${person1Name} ${money(accounts.sharedPerson1)} · ${person2Name} ${money(accounts.sharedPerson2)}`,
            breakdown: [
              `Aportado: ${person1Name} ${money(accounts.contributed1)} · ${person2Name} ${money(accounts.contributed2)}`,
              `Queda de cada uno, tras su parte de lo compartido: ${person1Name} ${money(accounts.sharedPerson1)} · ${person2Name} ${money(accounts.sharedPerson2)}`,
              "Lo que sobra para repartir es esta fila, no la cuenta de cada uno.",
            ],
          },
        ]
      : [
          {
            name: person1Name,
            today: today.person1Balance,
            expected: person1Balance,
            breakdown: [totalLine(person1Income, person1Expenses, person1Balance)],
          },
          {
            name: person2Name,
            today: today.person2Balance,
            expected: person2Balance,
            breakdown: [totalLine(person2Income, person2Expenses, person2Balance)],
          },
        ]

  // En móvil las tarjetas van en un carrusel horizontal: los puntos marcan la tarjeta visible.
  const carouselRef = useRef<HTMLDivElement>(null)
  const [activeCard, setActiveCard] = useState(0)
  const handleCarouselScroll = () => {
    const el = carouselRef.current
    const first = el?.firstElementChild as HTMLElement | null
    if (!el || !first) return
    const step = first.offsetWidth + parseFloat(getComputedStyle(el).columnGap || "0")
    setActiveCard(Math.min(cardCount - 1, Math.round(el.scrollLeft / step)))
  }
  const scrollToCard = (index: number) => {
    const card = carouselRef.current?.children[index] as HTMLElement | undefined
    card?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" })
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Título del resumen, centrado. En móvil solo el mes y el año, para ser más conciso.
          Un único título: uno oculto por clase seguiría sumando el margen de `space-y`. */}
      <h2 className="text-xl sm:text-2xl font-bold text-foreground text-center">
        <span className="hidden sm:inline">Resumen del mes de </span>
        {formatMonthYear(selectedMonth, selectedYear)}
      </h2>
      {/* Contenedor de las tarjetas, con diseño de cuadrícula responsivo. */}
      {/* Móvil: carrusel deslizable (una tarjeta a lo ancho, asomando la siguiente).
          Desde tablet: cuadrícula. */}
      <div
        ref={carouselRef}
        data-tour="summary"
        onScroll={handleCarouselScroll}
        className={cn(
          "flex gap-4 overflow-x-auto snap-x snap-mandatory -mx-4 px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          "md:grid md:grid-cols-2 md:gap-6 md:overflow-visible md:mx-0 md:px-0 md:pb-0",
          // Cuatro en línea solo con ancho de sobra: entre 1024 y 1280 px los nombres no cabrían.
          // En modo individual son dos (Balance, e Ingresos y gastos), una en cada mitad.
          showPerson2 && "xl:grid-cols-4",
        )}
      >
        {/* Tarjeta de Balance General */}
        <div className="relative shrink-0 w-[85%] md:w-auto snap-center bg-card-balance-bg rounded-2xl shadow-lg border p-6 overflow-hidden">
          {/* Icono de fondo (TrendingUp si balance positivo, TrendingDown si negativo) */}
          <div className="absolute bottom-4 right-4 text-muted-foreground opacity-10">
            {balance >= 0 ? <TrendingUp className="h-24 w-24" /> : <TrendingDown className="h-24 w-24" />}
          </div>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Balance</p>
              {/* Muestra el balance formateado, en verde si es positivo, rojo si es negativo. */}
              <p className={`text-2xl font-bold ${balanceColor(balance)}`}>{formatCurrency(balance)}</p>
              {showToday && !singleToday && <TodayLine value={today.balance} className={balanceColor(today.balance)} />}
            </div>
          </div>
          {singleToday && (
            <PersonFigures showToday colored rows={[{ name: person1Name, today: today.balance, expected: balance }]} />
          )}
          <div className={`${singleToday ? "mt-2" : rowsMargin(showToday)} space-y-1`}>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Ingresos:</span>
              <span className="text-green-600 font-medium">{formatCurrency(totalIncome)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Gastos:</span>
              <span className="text-red-600 font-medium">{formatCurrency(totalExpenses)}</span>
            </div>
            {nonComputableExpenses > 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground text-xs">No computables:</span>
                <span className="text-muted-foreground font-medium">{formatCurrency(nonComputableExpenses)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Modo individual: Ingresos y Gastos en una sola tarjeta partida en horizontal,
            arriba los ingresos y abajo los gastos, cada parte con su color. */}
        {!showPerson2 && (
          <div
            data-tour="card-expenses"
            className="shrink-0 w-[85%] md:w-auto snap-center grid grid-rows-2 rounded-2xl shadow-lg border overflow-hidden"
          >
            <div className="flex items-center justify-between gap-4 bg-card-income-bg px-6 py-4">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Ingresos</p>
                <p className="text-2xl font-bold text-green-600">{formatCurrency(totalIncome)}</p>
              </div>
              <DollarSign className="h-12 w-12 shrink-0 text-muted-foreground opacity-10" />
            </div>
            <div className="flex items-center justify-between gap-4 bg-card-expense-bg border-t px-6 py-4">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Gastos</p>
                <p className="text-2xl font-bold text-red-600">{formatCurrency(totalExpenses)}</p>
                {showToday && <TodayLine value={today.totalExpenses} />}
              </div>
              <TrendingDown className="h-12 w-12 shrink-0 text-muted-foreground opacity-10" />
            </div>
          </div>
        )}

        {/* Tarjetas de Ingresos y Gastos, con el desglose por persona */}
        {showPerson2 && (
          <>
            <div className="relative shrink-0 w-[85%] md:w-auto snap-center bg-card-income-bg rounded-2xl shadow-lg border p-6 overflow-hidden">
              {/* Icono de fondo (DollarSign) */}
              <div className="absolute bottom-4 right-4 text-muted-foreground opacity-10">
                <DollarSign className="h-24 w-24" />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Ingresos</p>
                  <p className="text-2xl font-bold text-green-600">{formatCurrency(totalIncome)}</p>
                  {showToday && <TodaySpacer />}
                </div>
              </div>
              <div className={`${rowsMargin(showToday)} space-y-1`}>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{person1Name}:</span>
                  <span className="font-medium text-foreground">{formatCurrency(person1Income)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{person2Name}:</span>
                  <span className="font-medium text-foreground">{formatCurrency(person2Income)}</span>
                </div>
              </div>
            </div>

            <div data-tour="card-expenses" className="relative shrink-0 w-[85%] md:w-auto snap-center bg-card-expense-bg rounded-2xl shadow-lg border p-6 overflow-hidden">
              {/* Icono de fondo (TrendingDown) */}
              <div className="absolute bottom-4 right-4 text-muted-foreground opacity-10">
                <TrendingDown className="h-24 w-24" />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-muted-foreground">Gastos</p>
                  <p className="text-2xl font-bold text-red-600">{formatCurrency(totalExpenses)}</p>
                  {showToday && <TodayLine value={today.totalExpenses} />}
                </div>
              </div>
              <PersonFigures
                showToday={showToday}
                rows={[
                  { name: person1Name, today: today.person1Expenses, expected: person1Expenses },
                  { name: person2Name, today: today.person2Expenses, expected: person2Expenses },
                ]}
              />
            </div>
          </>
        )}

        {/* Tarjeta de Balance Individual (oculta en modo individual si la Persona 2 no tiene cifras) */}
        {showPerson2 && (
          <div
            data-tour="card-individual"
            className="relative shrink-0 w-[85%] md:w-auto snap-center bg-card-balance-bg rounded-2xl shadow-lg border p-6 overflow-hidden"
          >
            {/* Icono de fondo (Users) */}
            <div className="absolute bottom-4 right-4 text-muted-foreground opacity-10">
              <Users className="h-24 w-24" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Balance Individual</p>
                {/* Mismo alto de línea que las cifras grandes de las otras tarjetas. */}
                <p className="text-lg leading-8 font-bold text-foreground">{usesShared ? "Por cuenta" : "Por persona"}</p>
                {showToday && <TodaySpacer />}
              </div>
            </div>
            <PersonFigures showToday={showToday} colored rows={individualRows} />
          </div>
        )}
      </div>
      {/* Puntos del carrusel (solo móvil) */}
      {/* Cada punto se pulsa en un área de 44 px de alto; el margen negativo no separa más las tarjetas. */}
      <div className="flex justify-center md:hidden -my-3">
        {Array.from({ length: cardCount }, (_, i) => (
          <button
            key={i}
            type="button"
            onClick={() => scrollToCard(i)}
            aria-label={`Ver tarjeta ${i + 1} de ${cardCount}`}
            aria-current={i === activeCard}
            className="flex h-11 min-w-9 items-center justify-center"
          >
            <span className={cn("h-2 rounded-full transition-all", i === activeCard ? "w-5 bg-primary" : "w-2 bg-muted-foreground/30")} />
          </button>
        ))}
      </div>
    </div>
  )
}
