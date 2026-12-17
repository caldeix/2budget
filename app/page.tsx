"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import type { AppData, Transaction, MonthlyReport, TransactionFormData } from "@/types"
import { useFinancialData as useFinancialDataContext } from "@/hooks/use-financial-data"
import { useCloudSession } from "@/hooks/use-cloud-session"
import { useVault } from "@/hooks/use-vault"
import { useCalculations } from "@/hooks/use-calculations"
import { useCopyPreviousMonth } from "@/hooks/use-copy-previous-month"
import { getCurrentMonth, getCurrentYear, formatMonthYear, calculateCumulativeBalances, getPreviousMonthYear, getMonthName, formatCurrency } from "@/lib/utils"
import {
  downloadAppData,
  getLastSeenMonth,
  hasAccountPromptBeenShown,
  hasAppData,
  hasSeenTourOnDevice,
  markAccountPromptShown,
  markTourSeenOnDevice,
  parseImportedData,
  setLastSeenMonth,
} from "@/lib/storage"
import { countPerson2OpenTransactions } from "@/lib/single-mode"
import { isClosingAdjustment, isPayable } from "@/lib/aggregations"
import { isHiddenFromViewer, partnerOf, type Person } from "@/lib/privacy"
import { laterSharedClosings, sharedBalanceUntil } from "@/lib/shared-account"
import { addMoney, isZeroMoney, subtractMoney } from "@/lib/money"
import { categoriesOf, categoryNameOf, normalizeName } from "@/lib/categories"
import { CategorySpreadModal } from "@/components/category-spread-modal"
import { evolutionViewsFor, lastMonths, monthlyEvolution, type EvolutionView } from "@/lib/evolution"
import { EvolutionCard } from "@/components/evolution-card"
import { GoalsModal, goalTabsFor } from "@/components/goals-modal"
import { BudgetsCard, BudgetsModal } from "@/components/budgets"
import { EventsCard, EventsModal } from "@/components/events"
import { tagEvents, tagsInUse } from "@/lib/tags"
import {
  belongsToBudget,
  budgetCrossing,
  budgetOwnerOf,
  budgetsOf,
  budgetStatuses,
  budgetTabsFor,
  countsForBudget,
  withBudgets,
  type BudgetOwner,
} from "@/lib/budgets"
import { summarizeGoals } from "@/lib/goals"

import { SummaryCards } from "@/components/summary-cards"
import { TransactionsTable } from "@/components/transactions-table"
import { TransactionForm } from "@/components/transaction-form"
import {
  AccountModal,
  AnnualSummaryModal,
  AppTour,
  CategoriesModal,
  DocumentationModal,
  EvolutionModal,
  MonthlyReportModal,
  preloadWindows,
  ReportDetailModal,
  SettingsModal,
} from "@/components/lazy-windows"
import { ReportButton, ReportsListModal, sortReportsDesc } from "@/components/reports-list-modal"
import { FloatingActions } from "@/components/floating-actions"
import { CumulativeBalanceCard } from "@/components/cumulative-balance-card"
import { UpdateNotice, UpdateRequired } from "@/components/update-notice"
import { UnreadableDataNotice } from "@/components/unreadable-data-notice"
import { LocalStorageNotice } from "@/components/local-storage-notice"
import { IosInstallNotice } from "@/components/ios-install-notice"
import { ClosingReminder } from "@/components/closing-reminder"
import { CopyReminder } from "@/components/copy-reminder"
import { TrendsStrip } from "@/components/trends-strip"
import { categoryTrends } from "@/lib/trends"
import { FlashMessage, type Flash } from "@/components/flash-message"
import { APP_VERSION, isOlderVersion } from "@/lib/app-version"
import { ConfirmCopyModal } from "@/components/confirm-copy-modal"
import { PaidReconciliationModal } from "@/components/paid-reconciliation-modal"
import { PendingAtCloseModal } from "@/components/pending-at-close-modal"
import { nextOpenMonth, pendingAtClose, planPending, previewPending, type PendingDecision, type PendingPlan } from "@/lib/closing-pending"
import { CloudStatus } from "@/components/cloud-status"
import { VaultUnlock } from "@/components/vault-unlock"
import { AuthScreen } from "@/components/auth-screen"
import { RecoveryCodeDialog } from "@/components/recovery-code-dialog"
import { MasterCheckDialog } from "@/components/master-check-dialog"
import { isMasterCheckDue } from "@/lib/cloud/master-check"
import { recordMasterCheck, recordTourCompleted } from "@/lib/cloud/repository"
import type { TourStep, TourWindow } from "@/components/app-tour"
import { getTourSteps } from "@/components/tour-steps"
import { createTourData } from "@/lib/tour-data"
import { createDemoData } from "@/lib/demo-data"
import { EmulatorBanner } from "@/components/emulator-banner"

import { Button } from "@/components/ui/button"
import { NonModalContext } from "@/components/ui/modal"
import { FileText, Calendar, Heart, AlertTriangle, List, BarChart3 } from "lucide-react"

// Cuenta de los presupuestos que enseña la tarjeta en este dispositivo (3.8.0).
const BUDGETS_VIEW_KEY = "2budget:budgets-view"
// Vista de la Evolución elegida en este dispositivo (3.4.0).
const EVOLUTION_VIEW_KEY = "2budget:evolution-view"
// En la tarjeta "Informes" solo se ven los últimos; el resto, en el modal con todos.
const RECENT_REPORTS = 3


export default function HomePage() {
  // Sesión en la nube: con hogar (y desbloqueado con la contraseña maestra), los datos se leen
  // y guardan cifrados en Firestore; si no, en local.
  const session = useCloudSession()
  const vault = useVault(session)
  const cloudTarget = useMemo(
    () =>
      session.services && session.householdId && vault.dek
        ? { db: session.services.db, householdId: session.householdId, dek: vault.dek }
        : null,
    [session.services, session.householdId, vault.dek],
  )

  // Tour de bienvenida: mientras dura, la app enseña datos ficticios (y no guarda nada).
  const [tourData, setTourData] = useState<AppData | null>(null)
  // Emulador (3.18.0): desde la pantalla de acceso, la app con datos inventados, sin cuenta. Los
  // cambios se ven pero no se guardan (ver `useFinancialData`). Al salir, el acceso abre «Crear cuenta».
  const [emulatorData, setEmulatorData] = useState<AppData | null>(null)
  const [authStartsWithSignUp, setAuthStartsWithSignUp] = useState(false)
  const isEmulator = emulatorData !== null
  const [tourSteps, setTourSteps] = useState<TourStep[] | null>(null)

  const {
    data,
    isLoading: isDataLoading,
    addTransaction,
    updateTransaction,
    applyCategoryToName,
    setTransactionsPaid,
    deleteTransaction,
    restoreTransaction,
    updateConfig,
    createOrUpdateReport,
    deleteReport,
    getTransactionsForMonth,
    getExistingReport,
    replaceAllData,
    addGoal,
    updateGoal,
    deleteGoal,
    moveToGoal,
    householdInfo,
    syncError,
    hasUnsyncedChanges,
    loadError,
  } = useFinancialDataContext(cloudTarget, tourData, emulatorData)
  // La app exige cuenta verificada (si la build trae Firebase): hasta entonces no hay datos que usar.
  // Una entrada con Google pendiente de decidir (¿ya tienes cuenta?) sigue en la pantalla de acceso.
  // En el emulador no hay cuenta ni hogar.
  const needsAuth =
    !isEmulator && session.enabled && (!session.user || !session.emailVerified || session.googleLink !== null)
  // Con hogar, los datos solo valen cuando está desbloqueado (antes, el hook aún tiene los locales).
  const isLoading =
    !session.ready ||
    needsAuth ||
    (!isEmulator && session.householdId !== null && vault.status !== "unlocked") ||
    isDataLoading
  // Hogar en la nube pero sin la clave en este dispositivo: hay que escribir la contraseña maestra.
  const isVaultLocked = !isEmulator && session.ready && vault.status === "locked"

  const [isTransactionFormOpen, setIsTransactionFormOpen] = useState(false)
  const [isReportModalOpen, setIsReportModalOpen] = useState(false)
  // Pendientes del mes que se va a cerrar (3.14.0): con ellos, la ventana de pendientes está abierta.
  const [pendingToClose, setPendingToClose] = useState<Transaction[] | null>(null)
  // Lo decidido con ellos: se aplica al generar el informe, no antes (si se cancela, no cambia nada).
  const [pendingPlan, setPendingPlan] = useState<PendingPlan | null>(null)
  const [selectedReport, setSelectedReport] = useState<MonthlyReport | null>(null)
  const [isReportsListOpen, setIsReportsListOpen] = useState(false)
  const [isEvolutionOpen, setIsEvolutionOpen] = useState(false)
  const [isGoalsOpen, setIsGoalsOpen] = useState(false)
  const [isBudgetsOpen, setIsBudgetsOpen] = useState(false)
  const [isAnnualSummaryOpen, setIsAnnualSummaryOpen] = useState(false)
  const [isCategoriesOpen, setIsCategoriesOpen] = useState(false)
  const [isEventsOpen, setIsEventsOpen] = useState(false)
  // Evento por el que se filtra la lista de transacciones (3.10.0).
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null)
  const [isSettingsModalOpen, setIsSettingsModal] = useState(false)
  const [isDocumentationModalOpen, setIsDocumentationModalOpen] = useState(false)
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false)
  // Código de recuperación recién generado: se muestra una sola vez.
  const [recoveryCodeToShow, setRecoveryCodeToShow] = useState<string | null>(null)

  // Comprobación mensual de la contraseña maestra (solo con el hogar desbloqueado).
  const profile = session.profile
  const isMasterCheckOpen =
    vault.status === "unlocked" && profile !== null && !recoveryCodeToShow && isMasterCheckDue(profile, new Date())
  // Perfiles sin fecha (creados antes de esta comprobación): se registra la de ahora sin preguntar.
  useEffect(() => {
    if (vault.status !== "unlocked" || !profile || profile.lastMasterCheckAt || !session.services || !session.user) return
    recordMasterCheck(session.services.db, session.user.uid)
  }, [vault.status, profile, session.services, session.user])

  // Ya con la cuenta verificada y sin hogar, la ventana de Cuenta se abre sola UNA vez por
  // usuario (no en cada recarga). Después, el aviso amarillo de la cabecera lo recuerda.
  useEffect(() => {
    const uid = session.user?.uid
    if (!session.ready || !uid || !session.emailVerified || session.householdId) return
    if (hasAccountPromptBeenShown(uid, "household")) return
    markAccountPromptShown(uid, "household")
    setIsAccountModalOpen(true)
  }, [session.ready, session.user, session.emailVerified, session.householdId])

  const [selectedMonth, setSelectedMonth] = useState(getCurrentMonth())
  const [selectedYear, setSelectedYear] = useState(getCurrentYear())


  const [isPaidReconcileOpen, setIsPaidReconcileOpen] = useState(false)
  const [reconcileExpenses, setReconcileExpenses] = useState<Transaction[]>([])
  const [reconcileLabel, setReconcileLabel] = useState<{ monthName: string; year: number }>({ monthName: "", year: 0 })
  // Avisos breves (copiar fijos, importar), en lugar de `alert()`.
  const [flash, setFlash] = useState<Flash | null>(null)
  const closeFlash = useCallback(() => setFlash(null), [])

  const [monthToCloseReport, setMonthToCloseReport] = useState(getCurrentMonth())
  const [yearToCloseReport, setYearToCloseReport] = useState(getCurrentYear())

  // Memorizado: un array nuevo en cada render anulaba el `useMemo` de `useCalculations`.
  const allTransactionsForSelectedMonth = useMemo(
    () => getTransactionsForMonth(selectedMonth, selectedYear),
    [getTransactionsForMonth, selectedMonth, selectedYear],
  )

  const actualCurrentMonth = getCurrentMonth()
  const actualCurrentYear = getCurrentYear()

  const isSelectedMonthCurrent = selectedMonth === actualCurrentMonth && selectedYear === actualCurrentYear
  const isSelectedMonthFuture =
    selectedYear > actualCurrentYear ||
    (selectedYear === actualCurrentYear && selectedMonth > actualCurrentMonth)
  const { month: previousMonth, year: previousYear } = getPreviousMonthYear(actualCurrentMonth, actualCurrentYear)
  const isSelectedMonthPrevious = selectedMonth === previousMonth && selectedYear === previousYear
  // Primera fecha admitida al añadir una transacción: el mes anterior mientras no esté cerrado (a
  // principios de mes aún se apunta algo olvidado); si ya tiene informe, el mes actual.
  const isPreviousMonthClosedNow = !!getExistingReport(previousMonth, previousYear)
  const minTransactionDate = isPreviousMonthClosedNow
    ? `${actualCurrentYear}-${String(actualCurrentMonth).padStart(2, "0")}-01`
    : `${previousYear}-${String(previousMonth).padStart(2, "0")}-01`

  const calculations = useCalculations(allTransactionsForSelectedMonth)
  const existingReportForActualMonth = getExistingReport(actualCurrentMonth, actualCurrentYear)
  const existingReportForSelectedMonth = getExistingReport(selectedMonth, selectedYear)
  const { month: prevOfSelectedMonth, year: prevOfSelectedYear } = getPreviousMonthYear(selectedMonth, selectedYear)
  const isPreviousMonthClosed = !!getExistingReport(prevOfSelectedMonth, prevOfSelectedYear)
  // Un mes futuro solo se bloquea para copiar si el mes anterior aún no tiene informe cerrado.
  const isCopyBlockedByFuture = isSelectedMonthFuture && !isPreviousMonthClosed
  // Un mes pasado con informe está cerrado: sus transacciones son de solo lectura. Para cambiar
  // algo se borra su informe (si es el último), y el mes vuelve a quedar abierto.
  const isSelectedMonthLocked = !!existingReportForSelectedMonth && !isSelectedMonthCurrent && !isSelectedMonthFuture
  // Si una fecha cae en un mes pasado con informe.
  const isDateLocked = useCallback(
    (date: string) => {
      const month = Number(date.slice(5, 7))
      const year = Number(date.slice(0, 4))
      const isPast = year < actualCurrentYear || (year === actualCurrentYear && month < actualCurrentMonth)
      return isPast && !!getExistingReport(month, year)
    },
    [actualCurrentMonth, actualCurrentYear, getExistingReport],
  )
  // Una transacción es de solo lectura si lo es su mes (para los resultados de otros meses al buscar).
  const isTransactionLocked = useCallback((t: Transaction) => isDateLocked(t.date), [isDateLocked])
  // Solo el último informe se puede borrar (p. ej. si se cerró el mes sin querer).
  const latestReportId = sortReportsDesc(data.reports)[0]?.id ?? null
  const cumulativeBalances = useMemo(() => calculateCumulativeBalances(data.transactions), [data.transactions])
  // Evolución mensual (ingresos, gastos y ahorro por mes) para la tarjeta del lateral y su modal.
  // Mi rol en el hogar (persona 1 o 2); `null` sin hogar en la nube.
  const viewerRole: Person | null = (session.user && householdInfo?.roles[session.user.uid]) || null
  // Evolución por cuenta (3.4.0): en pareja, la de quien mira o la compartida (ver `evolutionViewsFor`).
  const evolutionViews = useMemo(
    () =>
      evolutionViewsFor({
        viewer: viewerRole,
        singleMode: Boolean(data.config.singleMode),
        usesShared: cumulativeBalances.accounts.usesShared,
        person1Name: data.config.person1Name,
        person2Name: data.config.person2Name,
      }),
    [viewerRole, data.config.singleMode, data.config.person1Name, data.config.person2Name, cumulativeBalances.accounts.usesShared],
  )
  // La vista elegida se recuerda en este dispositivo y la sigue también la tarjeta del lateral (D-16).
  const [evolutionViewChoice, setEvolutionViewChoice] = useState<EvolutionView | null>(null)
  useEffect(() => {
    try {
      setEvolutionViewChoice(localStorage.getItem(EVOLUTION_VIEW_KEY) as EvolutionView | null)
    } catch {
      // Sin almacenamiento: la primera vista.
    }
  }, [])
  const chooseEvolutionView = useCallback((view: EvolutionView) => {
    setEvolutionViewChoice(view)
    try {
      localStorage.setItem(EVOLUTION_VIEW_KEY, view)
    } catch {
      // Sin almacenamiento, se elige de nuevo la próxima vez.
    }
  }, [])
  const evolutionView =
    evolutionViews.find((v) => v.value === evolutionViewChoice)?.value ?? evolutionViews[0].value
  const evolutionPoints = useMemo(() => monthlyEvolution(data.transactions, evolutionView), [data.transactions, evolutionView])
  // Metas de ahorro (3.3.0): se calculan sobre los meses cerrados, también el actual si ya se cerró (3.15.0) (ver `lib/goals.ts`).
  const goalsSummary = useMemo(
    () => summarizeGoals(data.transactions, data.reports, data.goals ?? []),
    [data.transactions, data.reports, data.goals],
  )
  // Presupuestos por categoría del mes que se está viendo (3.5.0), por cuenta (3.7.0): los míos y los
  // compartidos (ver `budgetTabsFor`). La tarjeta junta los de todas, del más ajustado al menos.
  const budgetTabs = useMemo(
    () =>
      budgetTabsFor({
        viewer: viewerRole,
        singleMode: Boolean(data.config.singleMode),
        person1Name: data.config.person1Name,
        person2Name: data.config.person2Name,
      }),
    [viewerRole, data.config.singleMode, data.config.person1Name, data.config.person2Name],
  )
  // Cuenta que enseña la tarjeta (3.8.0): «Míos» o «Compartidos», recordada en este dispositivo.
  const [budgetOwnerChoice, setBudgetOwnerChoice] = useState<BudgetOwner | null>(null)
  useEffect(() => {
    try {
      setBudgetOwnerChoice(localStorage.getItem(BUDGETS_VIEW_KEY) as BudgetOwner | null)
    } catch {
      // Sin almacenamiento: la primera cuenta.
    }
  }, [])
  const chooseBudgetOwner = useCallback((owner: BudgetOwner) => {
    setBudgetOwnerChoice(owner)
    try {
      localStorage.setItem(BUDGETS_VIEW_KEY, owner)
    } catch {
      // Se elige de nuevo la próxima vez.
    }
  }, [])
  const budgetCardOwner = budgetTabs.find((t) => t.owner === budgetOwnerChoice)?.owner ?? budgetTabs[0].owner
  const budgetCardStatuses = useMemo(
    () => budgetStatuses(allTransactionsForSelectedMonth, data.config, budgetCardOwner),
    [allTransactionsForSelectedMonth, data.config, budgetCardOwner],
  )
  // Eventos (3.10.0): gastos agrupados por etiqueta, y las etiquetas para sugerir al escribir.
  const events = useMemo(() => tagEvents(data.transactions), [data.transactions])
  const tagSuggestions = useMemo(() => tagsInUse(data.transactions), [data.transactions])
  // Tendencias (3.12.0): las categorías que más se apartan de lo normal, en las cuentas de los presupuestos.
  const trends = useMemo(
    () => categoryTrends(data.transactions, data.config, budgetTabs.map((t) => t.owner), selectedMonth, selectedYear),
    [data.transactions, data.config, budgetTabs, selectedMonth, selectedYear],
  )
  const trendOwnerLabel = useCallback(
    (owner: BudgetOwner) => {
      if (data.config.singleMode) return null
      if (owner === "shared") return "compartido"
      return owner === viewerRole ? "tuyo" : owner === "person1" ? data.config.person1Name : data.config.person2Name
    },
    [data.config.singleMode, data.config.person1Name, data.config.person2Name, viewerRole],
  )
  // Elegir un evento: la lista enseña todo lo suyo (en todos los meses) y se lleva a la vista.
  const showEvent = useCallback((tag: string) => {
    setTagFilter(tag)
    setIsEventsOpen(false)
    window.setTimeout(() => document.getElementById("transactions-list")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50)
  }, [])
  // El mes terminado sin informe más ANTIGUO, para el recordatorio de cierre (3.18.2). Los meses se cierran
  // en orden: el saldo de la compartida de cada uno parte del cierre anterior.
  const nextToClose = goalsSummary.unclosedMonths[0] ?? null
  const recentEvolution = useMemo(() => lastMonths(evolutionPoints, new Date(), 6), [evolutionPoints])

  // Privacidad en pareja: si mi pareja me oculta sus transacciones individuales (mi rol, arriba).
  const isAmountHidden = useCallback(
    (t: Transaction) => isHiddenFromViewer(t, viewerRole, data.config),
    [viewerRole, data.config],
  )
  // Copiar los fijos, ingresos y aportaciones del mes anterior (ver el hook). Lo que mi pareja me
  // oculta no se copia: lo copia ella (3.15.0).
  const copyPrevious = useCopyPreviousMonth({
    selectedMonth,
    selectedYear,
    monthTransactions: allTransactionsForSelectedMonth,
    getTransactionsForMonth,
    addTransaction,
    onFlash: setFlash,
    isAmountHidden,
    viewer: viewerRole,
  })
  const { hasNothingToCopy, leftForPartner, previousMonthHasContributions } = copyPrevious
  const handleHideOwnFromPartnerChange = (hidden: boolean) => {
    if (!viewerRole) return
    updateConfig({
      ...data.config,
      hideIndividualFromPartner: { ...data.config.hideIndividualFromPartner, [viewerRole]: hidden },
    })
  }

  // Nombres ya usados (sin los ajustes de cierre), del más reciente al más antiguo, para
  // sugerirlos al escribir el nombre de una transacción.
  const nameSuggestions = useMemo(() => {
    const seen = new Set<string>()
    const out: { name: string; type: Transaction["type"]; categoryId?: string }[] = []
    for (const t of [...data.transactions].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))) {
      const name = t.name.trim()
      const key = `${t.type}:${name.toLowerCase()}`
      if (!name || isClosingAdjustment(t) || seen.has(key)) continue
      seen.add(key)
      out.push({ name, type: t.type, categoryId: t.categoryId })
    }
    return out
  }, [data.transactions])

  // Al poner categoría a un nombre que ya se usó antes sin ella, se ofrece aplicarla a las anteriores.
  const [categorySpread, setCategorySpread] = useState<{
    name: string
    type: Transaction["type"]
    categoryId: string
    count: number
  } | null>(null)

  const handleAddOrUpdateTransaction = (transactionData: TransactionFormData) => {
    const editedId = editingTransaction?.id
    warnIfBudgetCrossed(transactionData, editedId)
    if (editingTransaction) {
      updateTransaction(editingTransaction.id, transactionData)
      setEditingTransaction(null)
    } else {
      addTransaction(transactionData)
    }

    const { name, type, categoryId } = transactionData
    if (!categoryId || isTourActive) return
    const target = normalizeName(name)
    const count = data.transactions.filter(
      (t) =>
        t.id !== editedId &&
        t.type === type &&
        !t.categoryId &&
        !isClosingAdjustment(t) &&
        normalizeName(t.name) === target,
    ).length
    if (count > 0) setCategorySpread({ name: name.trim(), type, categoryId, count })
  }

  /**
   * Aviso al guardar un gasto que lleva su categoría al 80 % de su presupuesto o por encima (3.5.0):
   * se compara lo gastado en ese mes antes y después del cambio.
   */
  const warnIfBudgetCrossed = (transactionData: TransactionFormData, editedId?: string) => {
    const { type, categoryId, amount, date } = transactionData
    const singleMode = Boolean(data.config.singleMode)
    // El presupuesto de la cuenta del gasto (3.7.0): el de su dueño o el compartido. Solo se avisa de los
    // que ve quien apunta (los suyos y los compartidos), no de los de la pareja.
    const owner = budgetOwnerOf(transactionData, singleMode)
    const limit = categoryId ? budgetsOf(data.config, owner)[categoryId] : undefined
    if (type !== "expense" || !categoryId || !limit || isTourActive || !budgetTabs.some((t) => t.owner === owner)) return
    const monthKey = date.slice(0, 7)
    const ofCategory = data.transactions.filter(
      (t) =>
        t.date.startsWith(monthKey) &&
        countsForBudget(t) &&
        t.categoryId === categoryId &&
        belongsToBudget(t, owner, singleMode),
    )
    const before = addMoney(...ofCategory.map((t) => t.amount))
    const after = addMoney(...ofCategory.filter((t) => t.id !== editedId).map((t) => t.amount), amount)
    const crossed = budgetCrossing(limit, before, after)
    if (!crossed) return
    const name = `${categoryNameOf(data.config, { categoryId })}${owner === "shared" && !singleMode ? " (compartido)" : ""}`
    setFlash(
      crossed === "over"
        ? { text: `${name}: te has pasado del presupuesto este mes (${formatCurrency(after)} de ${formatCurrency(limit)}).`, tone: "error" }
        : { text: `${name}: llevas ${formatCurrency(after)} de ${formatCurrency(limit)} este mes.`, tone: "warning" },
    )
  }

  const handleEditTransaction = (transaction: Transaction) => {
    setEditingTransaction(transaction)
    setIsTransactionFormOpen(true)
  }

  // Borrar no pide confirmación, pero se puede deshacer desde el aviso (3.19.0).
  const handleDeleteTransaction = (id: string) => {
    const deleted = data.transactions.find((t) => t.id === id)
    if (!deleted || isTourActive) return
    deleteTransaction(id)
    setFlash({
      text: `«${deleted.name}» borrado.`,
      tone: "success",
      action: { label: "Deshacer", onClick: () => restoreTransaction(deleted) },
    })
  }

  const handleCloseTransactionForm = () => {
    setIsTransactionFormOpen(false)
    setEditingTransaction(null)
  }

  // Abre el cierre de un mes. Si le queda algo sin pagar, antes se decide qué pasa con ello (3.14.0,
  // ver `lib/closing-pending.ts`); también en el mes en curso (3.14.1): si se cierra, es que ya acabó.
  const openReportModal = (month: number, year: number) => {
    setMonthToCloseReport(month)
    setYearToCloseReport(year)
    setPendingPlan(null)
    const pending = pendingAtClose(getTransactionsForMonth(month, year))
    if (pending.length > 0) setPendingToClose(pending)
    else setIsReportModalOpen(true)
  }

  // A qué mes pasa lo que llega tarde: el primero sin cerrar (ver `nextOpenMonth`).
  const pendingMoveTo = nextOpenMonth(monthToCloseReport, yearToCloseReport, (m, y) => Boolean(getExistingReport(m, y)))

  const handlePendingConfirm = (decisions: Record<string, PendingDecision>) => {
    setPendingPlan(planPending(pendingToClose ?? [], decisions, pendingMoveTo))
    setPendingToClose(null)
    setIsReportModalOpen(true)
  }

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
    () => closingTransactions.filter((t) => t.date.startsWith(`${yearToCloseReport}-${String(monthToCloseReport).padStart(2, "0")}`)),
    [closingTransactions, monthToCloseReport, yearToCloseReport],
  )

  const handleOpenReportModalForCurrentMonth = () => openReportModal(actualCurrentMonth, actualCurrentYear)

  // Recordatorio de cierre (3.4.1): abre el cierre del mes terminado sin informe más antiguo.
  const handleOpenReportModalForMonth = (month: number, year: number) => openReportModal(month, year)

  const handleOpenReportModalForSelectedMonth = () => openReportModal(selectedMonth, selectedYear)

  // Cierres posteriores con compartida que aún se pueden actualizar (el mes anterior y el actual; los más
  // antiguos son de solo lectura). Con actualizar esos basta: su saldo arrastra todo lo de antes.
  const laterClosingsToUpdate = (month: number, year: number) =>
    laterSharedClosings(data.reports, month, year).filter(
      (r) =>
        (r.month === previousMonth && r.year === previousYear) ||
        (r.month === actualCurrentMonth && r.year === actualCurrentYear),
    )

  const handleReportSubmission = (
    reportDataFromModal: Omit<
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
    >,
    adjustmentTransactionsToCreate: Omit<Transaction, "id" | "createdAt">[],
  ) => {
    const { month, year } = reportDataFromModal
    const existingReport = getExistingReport(month, year)
    // Saldo de la compartida al acabar el mes, antes de este cierre (con el ajuste que ya tuviera).
    const previousShared = addMoney(
      sharedBalanceUntil(data.transactions, month, year).shared,
      existingReport?.sharedAdjustment ?? 0,
    )
    if (pendingPlan) applyPendingPlan(pendingPlan)
    createOrUpdateReport(reportDataFromModal, adjustmentTransactionsToCreate, existingReport?.id)
    closeReportModal()
    // Si cambia el saldo de la compartida, los cierres siguientes con compartida dejan de cuadrar. También
    // al cerrar por primera vez un mes anterior a otro ya cerrado (3.18.2).
    const { sharedRealMoney } = reportDataFromModal
    const hasLater = laterSharedClosings(data.reports, month, year).length > 0
    if (hasLater && sharedRealMoney !== undefined && !isZeroMoney(subtractMoney(sharedRealMoney, previousShared))) {
      const next = laterClosingsToUpdate(month, year)[0]
      setFlash({
        text: next
          ? `Informe guardado. Actualiza ahora el cierre de ${formatMonthYear(next.month, next.year)} para que la compartida vuelva a cuadrar.`
          : "Informe guardado. La compartida volverá a cuadrar al cerrar el próximo mes con su saldo real.",
        tone: "warning",
      })
    } else if (!isTourActive) {
      // También quita el aviso de un cierre anterior que pedía actualizar este.
      setFlash({ text: `${formatMonthYear(month, year)} ${existingReport ? "actualizado" : "cerrado"}.`, tone: "success" })
    }
  }

  const handleViewReport = (report: MonthlyReport) => {
    setSelectedReport(report)
  }

  // Importar sirve igual en local y en la nube: los datos pasan por `replaceAllData`.
  // Antes de sustituir se descarga una copia de lo que había (si había algo), por si el archivo no era
  // el que tocaba.
  const handleImportData = (content: string): boolean => {
    const imported = parseImportedData(content)
    if (!imported.ok) {
      setFlash({ text: imported.error, tone: "error" })
      return false
    }
    const hadData = hasAppData(data)
    if (hadData) downloadAppData(data, "antes-de-importar")
    // En un hogar, lo que cada persona oculta lo decide ella: un archivo no lo cambia (3.19.0).
    const config = { ...imported.data.config }
    if (cloudTarget) {
      if (data.config.hideIndividualFromPartner) config.hideIndividualFromPartner = data.config.hideIndividualFromPartner
      else delete config.hideIndividualFromPartner
    }
    replaceAllData({ ...imported.data, config })
    setFlash({
      text: hadData ? "Datos importados. Se ha descargado una copia de los anteriores." : "Datos importados.",
      tone: "success",
    })
    return true
  }

  const handleClearData = () => {
    replaceAllData({ transactions: [], reports: [], config: data.config, goals: [] })
  }

  // Marca el mes real actual como "visto" en localStorage.
  const markCurrentMonthSeen = useCallback(() => {
    const now = new Date()
    setLastSeenMonth(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`)
  }, [])

  const finishReconcile = useCallback(() => {
    markCurrentMonthSeen()
    setIsPaidReconcileOpen(false)
    setReconcileExpenses([])
  }, [markCurrentMonthSeen])

  // "Marcar todas": todos los gastos del mes que se cierra quedan pagados.
  // Solo se envía lo que se ha cambiado en la ventana (3.1.1): si la pareja marcó o desmarcó algo
  // mientras estaba abierta, no se le deshace.
  const handleReconcileMarkAll = () => {
    const toPaid = reconcileExpenses.filter((e) => !e.paid).map((e) => e.id)
    if (toPaid.length) setTransactionsPaid(toPaid, true)
    finishReconcile()
  }

  // "Guardar": los marcados quedan pagados y los desmarcados, sin pagar (respecto a cómo se abrió).
  const handleReconcileSave = (paidIds: string[]) => {
    const paidSet = new Set(paidIds)
    const toPaid = reconcileExpenses.filter((e) => paidSet.has(e.id) && !e.paid).map((e) => e.id)
    const toUnpaid = reconcileExpenses.filter((e) => !paidSet.has(e.id) && e.paid).map((e) => e.id)
    if (toPaid.length) setTransactionsPaid(toPaid, true)
    if (toUnpaid.length) setTransactionsPaid(toUnpaid, false)
    finishReconcile()
  }

  // La app puede pasar días abierta en el móvil (3.19.0): al volver a ella, si ha cambiado el mes, se pasa
  // al nuevo (si se estaba viendo el que era el actual) y se vuelve a ofrecer lo del mes que termina.
  const knownMonthRef = useRef({ month: actualCurrentMonth, year: actualCurrentYear })
  const [monthChanges, setMonthChanges] = useState(0)
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return
      const known = knownMonthRef.current
      const now = { month: getCurrentMonth(), year: getCurrentYear() }
      if (now.month === known.month && now.year === known.year) return
      knownMonthRef.current = now
      if (selectedMonth === known.month && selectedYear === known.year) {
        setSelectedMonth(now.month)
        setSelectedYear(now.year)
      }
      hasCheckedMonthChange.current = false
      setMonthChanges((count) => count + 1)
    }
    document.addEventListener("visibilitychange", handleVisibility)
    return () => document.removeEventListener("visibilitychange", handleVisibility)
  }, [selectedMonth, selectedYear])

  // Detección de cambio de mes real: al abrir la app en un mes de calendario nuevo,
  // ofrece reconciliar (marcar pagados) los gastos del mes que se acaba de cerrar.
  // Espera a que los datos estén cargados: en la nube llegan después del primer render.
  const hasCheckedMonthChange = useRef(false)
  useEffect(() => {
    // En el emulador no se pregunta por los pagos del mes anterior (ni se apunta el mes visto).
    if (isLoading || isEmulator || hasCheckedMonthChange.current) return
    // Con otra ventana abierta no se interrumpe: se preguntará la próxima vez que se abra la app.
    if (monthChanges > 0 && isAnyModalOpen) return
    hasCheckedMonthChange.current = true

    const now = new Date()
    const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
    const lastSeen = getLastSeenMonth()

    if (!lastSeen) {
      // Primer uso: registra el mes actual sin mostrar nada (evita avalancha con el histórico).
      setLastSeenMonth(currentKey)
      return
    }

    if (lastSeen !== currentKey) {
      const { month: prevMonth, year: prevYear } = getPreviousMonthYear(getCurrentMonth(), getCurrentYear())
      // Gastos y aportaciones (las aportaciones se marcan como enviadas igual que un gasto pagado).
      const prevExpenses = getTransactionsForMonth(prevMonth, prevYear).filter(isPayable)
      const hasUnpaid = prevExpenses.some((t) => !t.paid)

      if (prevExpenses.length > 0 && hasUnpaid) {
        setReconcileExpenses(prevExpenses)
        setReconcileLabel({ monthName: getMonthName(prevMonth), year: prevYear })
        setIsPaidReconcileOpen(true)
      } else {
        // Nada pendiente del mes anterior: solo actualiza el marcador.
        setLastSeenMonth(currentKey)
      }
    }
    // Se ejecuta cuando terminan de cargar los datos y si cambia el mes con la app abierta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, monthChanges])

  // --- Tour de bienvenida ---
  // Se muestra una sola vez por usuario: queda marcado en su perfil (en todos sus dispositivos)
  // y en este dispositivo. Sin cuenta (build solo local), solo en el dispositivo.
  const uid = session.user?.uid ?? null
  const isTourActive = tourData !== null
  // Durante el tour, la app de detrás queda inerte: ni el tabulador ni un lector de pantalla salen
  // del tour (el tour y sus modales van en portales, fuera de este contenedor).
  const appRootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    appRootRef.current?.toggleAttribute("inert", isTourActive)
  }, [isTourActive])
  const hasSeenTour = hasSeenTourOnDevice(uid) || Boolean(profile?.tourCompletedAt)
  // Con cuenta, hay que esperar al perfil para saber si ya lo vio.
  const isProfileReady = isEmulator || !session.enabled || profile !== null
  const isAnyModalOpen =
    isMasterCheckOpen ||
    recoveryCodeToShow !== null ||
    isPaidReconcileOpen ||
    isAccountModalOpen ||
    isTransactionFormOpen ||
    isReportModalOpen ||
    selectedReport !== null ||
    isReportsListOpen ||
    isEvolutionOpen ||
    isGoalsOpen ||
    isBudgetsOpen ||
    isAnnualSummaryOpen ||
    isCategoriesOpen ||
    isEventsOpen ||
    pendingToClose !== null ||
    isSettingsModalOpen ||
    isDocumentationModalOpen ||
    copyPrevious.isConfirmOpen
  // Acceso rápido (3.11.0): `?accion=nueva` (el atajo del icono instalado) abre el formulario de
  // transacción en cuanto la app está lista, y se quita de la dirección para que recargar no lo repita.
  const hasHandledQuickAction = useRef(false)
  useEffect(() => {
    if (hasHandledQuickAction.current || !isProfileReady || isLoading || isVaultLocked || needsAuth) return
    hasHandledQuickAction.current = true
    const url = new URL(window.location.href)
    if (url.searchParams.get("accion") !== "nueva") return
    url.searchParams.delete("accion")
    window.history.replaceState(null, "", url.pathname + url.search + url.hash)
    setEditingTransaction(null)
    setIsTransactionFormOpen(true)
  }, [isProfileReady, isLoading, isVaultLocked, needsAuth])

  // En el emulador, el tour no arranca solo (cambiaría sus datos por los del tour); está en la Ayuda.
  const canAutoStartTour =
    !isEmulator && !isTourActive && !hasSeenTour && isProfileReady && !isLoading && !isVaultLocked && !needsAuth && !isAnyModalOpen

  const startTour = useCallback(() => {
    // Siempre sobre el mes actual, con los nombres y el modo de la configuración real.
    setSelectedMonth(getCurrentMonth())
    setSelectedYear(getCurrentYear())
    window.scrollTo({ top: 0 })
    setTourData(createTourData(new Date(), data.config))
    setTourSteps(
      getTourSteps({
        person1Name: data.config.person1Name,
        person2Name: data.config.person2Name,
        singleMode: Boolean(data.config.singleMode),
        cloud: session.enabled,
        isDesktop: window.matchMedia("(min-width: 640px)").matches,
      }),
    )
  }, [data.config, session.enabled])

  // El tour abre el formulario de transacción y el cierre de mes para enseñarlos por dentro.
  const handleTourOpenChange = useCallback((open: TourWindow | null) => {
    setEditingTransaction(null)
    setIsTransactionFormOpen(open === "transaction-form")
    if (open === "close-month") {
      setMonthToCloseReport(getCurrentMonth())
      setYearToCloseReport(getCurrentYear())
    }
    setIsReportModalOpen(open === "close-month")
  }, [])

  const finishTour = useCallback(() => {
    setTourData(null)
    setTourSteps(null)
    setIsTransactionFormOpen(false)
    setIsReportModalOpen(false)
    markTourSeenOnDevice(uid)
    if (session.services && uid) recordTourCompleted(session.services.db, uid)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }, [uid, session.services])

  // Arranca solo la primera vez, cuando no hay ninguna otra ventana abierta. La espera deja que
  // se abran antes las que salen al cargar (p. ej. la de gastos pagados del mes anterior).
  useEffect(() => {
    if (!canAutoStartTour) return
    const timer = setTimeout(startTour, 600)
    return () => clearTimeout(timer)
  }, [canAutoStartTour, startTour])

  // Con la app ya en pantalla, se descarga el código de las ventanas (ver `lazy-windows.tsx`).
  useEffect(() => {
    if (isLoading) return
    const timer = window.setTimeout(preloadWindows, 1000)
    return () => window.clearTimeout(timer)
  }, [isLoading])

  // La app exige una cuenta con el email verificado (si la build trae Firebase; si no, es solo local).
  if (session.ready && needsAuth) {
    return (
      <AuthScreen
        session={session}
        startWithSignUp={authStartsWithSignUp}
        onTryEmulator={() => {
          setSelectedMonth(getCurrentMonth())
          setSelectedYear(getCurrentYear())
          setEmulatorData(createDemoData(new Date()))
          window.scrollTo({ top: 0 })
        }}
      />
    )
  }

  if (isVaultLocked) {
    return <VaultUnlock session={session} vault={vault} onRecoveryCode={setRecoveryCodeToShow} />
  }

  // No se ha podido abrir el hogar: no se enseñan datos de otro sitio ni se guarda nada.
  if (loadError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-background">
        <div className="max-w-md space-y-4 text-center">
          <AlertTriangle className="h-10 w-10 text-amber-600 mx-auto" />
          <h1 className="text-2xl font-bold text-foreground">No se ha podido abrir tu hogar</h1>
          <p className="text-muted-foreground">{loadError}</p>
          <p className="text-sm text-muted-foreground">
            Tus datos siguen en la nube; no se ha cambiado nada. Comprueba la conexión y vuelve a intentarlo.
          </p>
          <Button onClick={() => window.location.reload()}>Reintentar</Button>
        </div>
      </div>
    )
  }

  // Los datos del hogar necesitan una versión más nueva que esta (ver `lib/app-version.ts`).
  if (householdInfo?.minAppVersion && isOlderVersion(APP_VERSION, householdInfo.minAppVersion)) {
    return <UpdateRequired minVersion={householdInfo.minAppVersion} />
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Cargando...</p>
        </div>
      </div>
    )
  }

  return (
    <NonModalContext.Provider value={isTourActive}>
    <div ref={appRootRef} className="min-h-screen bg-background">
      {isEmulator && (
        <EmulatorBanner
          onCreateAccount={() => {
            setEmulatorData(null)
            setAuthStartsWithSignUp(true)
            window.scrollTo({ top: 0 })
          }}
        />
      )}
      <header className="bg-card shadow-lg border-b border-border">
        <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="relative flex justify-center items-center h-12 sm:h-16">
            <h1 className="text-xl sm:text-2xl font-bold text-foreground relative">
              2Budge
              <span className="relative inline-block">
                t
                <Heart className="h-3 w-3 fill-red-500 text-red-500 absolute -top-1 -right-1" />
              </span>
            </h1>
            {/* Cuenta: nube con hogar, o modo local (solo si la build trae Firebase). */}
            {session.enabled && !isEmulator && (
              <CloudStatus
                session={session}
                singleMode={data.config.singleMode}
                onOpenAccount={() => setIsAccountModalOpen(true)}
                hasUnsyncedChanges={hasUnsyncedChanges}
              />
            )}
          </div>
        </div>
      </header>

      {syncError && (
        <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
          <div className="flex items-start gap-3 rounded-2xl border border-amber-100 bg-amber-50 p-4">
            <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
            <p className="text-sm text-amber-600">{syncError}</p>
          </div>
        </div>
      )}

      {/* Documentos dañados que no se han podido leer: el resto funciona (ver `createDecryptingCache`). */}
      {householdInfo?.unreadable ? (
        <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
          <div className="flex items-start gap-3 rounded-2xl border border-amber-100 bg-amber-50 p-4">
            <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5 shrink-0" />
            <p className="text-sm text-amber-600">
              {householdInfo.unreadable === 1
                ? "Hay un movimiento o informe que no se ha podido leer (está dañado)."
                : `Hay ${householdInfo.unreadable} movimientos o informes que no se han podido leer (están dañados).`}{" "}
              El resto de tus datos funciona con normalidad y no se ha borrado nada.
            </p>
          </div>
        </div>
      ) : null}

      {/* Mes terminado sin cerrar: no cuenta para las metas (3.4.1). */}
      {!isTourActive && nextToClose && (
        <ClosingReminder
          month={nextToClose.month}
          year={nextToClose.year}
          newerCount={goalsSummary.unclosedMonths.length - 1}
          onCloseMonth={() => handleOpenReportModalForMonth(nextToClose.month, nextToClose.year)}
        />
      )}

      {/* Mi pareja ya preparó el mes y falta lo mío: lo que le oculto no lo copia ella (3.15.0). */}
      {!isTourActive && !isSelectedMonthLocked && !isCopyBlockedByFuture && copyPrevious.mineMissing.length > 0 && (
        <CopyReminder
          month={selectedMonth}
          year={selectedYear}
          count={copyPrevious.mineMissing.length}
          onCopy={copyPrevious.prepare}
        />
      )}

      {/* Modo local: los datos solo están en este navegador (ver `LocalStorageNotice`). */}
      {!cloudTarget && !isTourActive && !isEmulator && <UnreadableDataNotice />}
      {!cloudTarget && !isTourActive && !isEmulator && <LocalStorageNotice />}
      {/* Con cuenta: cómo instalarla en iPhone (Safari no lo ofrece solo). */}
      {cloudTarget && !isTourActive && <IosInstallNotice />}

      {/* En pantallas anchas, margen para que el pie fijo no tape el final; en las demás, el pie va detrás. */}
      {/* `<main>` (3.22.1): los lectores de pantalla saltan directos al contenido. */}
      <main className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-8 pb-8 wide:pb-24">
        <SummaryCards
          totalIncome={calculations.totalIncome}
          totalExpenses={calculations.totalExpenses}
          balance={calculations.balance}
          person1Income={calculations.person1Income}
          person2Income={calculations.person2Income}
          person1Expenses={calculations.person1Expenses}
          person2Expenses={calculations.person2Expenses}
          person1Balance={calculations.person1Balance}
          person2Balance={calculations.person2Balance}
          person1Name={data.config.person1Name}
          person2Name={data.config.person2Name}
          selectedMonth={selectedMonth}
          selectedYear={selectedYear}
          nonComputableExpenses={calculations.nonComputableExpenses}
          singleMode={data.config.singleMode}
          accounts={calculations.accounts}
          today={calculations.today}
          // "Hoy" solo tiene sentido si queda algo por pagar y el mes ya ha empezado.
          showToday={calculations.hasPendingExpenses && !isSelectedMonthFuture}
        />

        {/* Tendencias del mes (3.12.0): solo si alguna categoría se aparta mucho de lo normal. */}
        {!isTourActive && (
          <TrendsStrip
            trends={trends}
            month={selectedMonth}
            year={selectedYear}
            isCurrentMonth={selectedMonth === actualCurrentMonth && selectedYear === actualCurrentYear}
            ownerLabel={trendOwnerLabel}
          />
        )}

        {/* Desde 1280 px, el lateral mide lo mismo que una tarjeta del resumen (4 columnas con
            separación de 24 px): así la lista de transacciones empieza donde empieza la tarjeta de Ingresos. */}
        <div className="flex flex-col lg:flex-row gap-8 xl:gap-6 mt-8">
          <aside className="w-full lg:w-80 xl:w-[calc((100%-72px)/4)] xl:shrink-0 space-y-8">
            <CumulativeBalanceCard
              totalBalance={cumulativeBalances.totalBalance}
              person1TotalBalance={cumulativeBalances.person1TotalBalance}
              person2TotalBalance={cumulativeBalances.person2TotalBalance}
              person1Name={data.config.person1Name}
              person2Name={data.config.person2Name}
              singleMode={data.config.singleMode}
              accounts={cumulativeBalances.accounts}
              onOpen={() => setIsGoalsOpen(true)}
            />

            <EvolutionCard
              points={recentEvolution}
              onOpen={() => setIsEvolutionOpen(true)}
              viewLabel={evolutionViews.length > 1 ? evolutionViews.find((v) => v.value === evolutionView)?.label : undefined}
            />

            <BudgetsCard
              tabs={budgetTabs}
              owner={budgetCardOwner}
              onOwnerChange={chooseBudgetOwner}
              statuses={budgetCardStatuses}
              month={selectedMonth}
              year={selectedYear}
              onOpen={() => setIsBudgetsOpen(true)}
            />

            <EventsCard
              events={events}
              person1Name={data.config.person1Name}
              person2Name={data.config.person2Name}
              showPeople={!data.config.singleMode}
              onSelect={showEvent}
              onOpenAll={() => setIsEventsOpen(true)}
            />

            <div data-tour="reports" className="bg-card rounded-2xl shadow-lg border">
              <div className="p-6 border-b border-border">
                <h3 className="text-lg font-semibold text-foreground flex items-center gap-2">
                  <Calendar className="h-5 w-5" />
                  Informes
                </h3>
              </div>
              <div className="p-4">
                <div className="mb-4 flex gap-2">
                  {data.reports.length > 0 && (
                    // En PC la columna es estrecha: solo el icono, para que el otro botón quepa entero.
                    <Button
                      onClick={() => setIsReportsListOpen(true)}
                      variant="outline"
                      className="shrink-0 flex items-center gap-2 lg:px-3"
                      title="Ver todos los informes"
                      data-tour="reports-all"
                      aria-label="Ver todos los informes"
                    >
                      <List className="h-4 w-4" />
                      <span className="lg:hidden">Todos</span>
                    </Button>
                  )}
                  {data.transactions.length > 0 && (
                    // Resumen del año (3.6.0); como «Todos», solo el icono en PC.
                    <Button
                      onClick={() => setIsAnnualSummaryOpen(true)}
                      variant="outline"
                      className="shrink-0 flex items-center gap-2 lg:px-3"
                      title="Resumen anual"
                      data-tour="annual-summary"
                      aria-label="Resumen anual"
                    >
                      <BarChart3 className="h-4 w-4" />
                      <span className="lg:hidden">Año</span>
                    </Button>
                  )}
                  <Button
                    onClick={handleOpenReportModalForCurrentMonth}
                    variant="secondary"
                    className="flex-1 min-w-0 flex items-center gap-2"
                  >
                    <FileText className="h-4 w-4" />
                    {existingReportForActualMonth ? "Actualizar Mes Actual" : "Cerrar Mes Actual"}
                  </Button>
                </div>

                {/* Un mes pasado sin informe se puede cerrar (generar) siempre; actualizarlo, solo si es
                    el mes anterior al actual: los más antiguos ya son de solo lectura. */}
                {!isSelectedMonthCurrent &&
                  !isSelectedMonthFuture &&
                  (!existingReportForSelectedMonth || isSelectedMonthPrevious) && (
                  <div className="mb-4">
                    <Button
                      onClick={handleOpenReportModalForSelectedMonth}
                      variant="secondary"
                      className="w-full flex items-center gap-2"
                    >
                      <FileText className="h-4 w-4" />
                      {existingReportForSelectedMonth
                        ? `Actualizar informe ${formatMonthYear(selectedMonth, selectedYear)}`
                        : `Generar informe ${formatMonthYear(selectedMonth, selectedYear)}`}
                    </Button>
                  </div>
                )}

                {data.reports.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <FileText className="h-12 w-12 mx-auto mb-4 text-muted" />
                    <p className="text-sm">No hay informes generados</p>
                    <p className="text-xs text-muted-foreground mt-1">Cierra un mes para generar tu primer informe</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {sortReportsDesc(data.reports)
                      .slice(0, RECENT_REPORTS)
                      .map((report) => (
                        <ReportButton key={report.id} report={report} onClick={() => handleViewReport(report)} />
                      ))}
                  </div>
                )}
              </div>
            </div>
          </aside>

          {/* `min-w-0`: sin él, la tabla ensancha la columna y la página entera se desplaza en horizontal. */}
          <div id="transactions-list" className="flex-1 min-w-0 space-y-8 scroll-mt-4">
            <TransactionsTable
              transactions={allTransactionsForSelectedMonth}
              tagFilter={tagFilter}
              onTagFilterChange={setTagFilter}
              person1Name={data.config.person1Name}
              person2Name={data.config.person2Name}
              onEdit={handleEditTransaction}
              onDelete={handleDeleteTransaction}
              onTogglePaid={(id, paid) => setTransactionsPaid([id], paid)}
              selectedMonth={selectedMonth}
              selectedYear={selectedYear}
              onMonthChange={setSelectedMonth}
              onYearChange={setSelectedYear}
              singleMode={data.config.singleMode}
              locked={isSelectedMonthLocked}
              allTransactions={data.transactions}
              isTransactionLocked={isTransactionLocked}
              isAmountHidden={isAmountHidden}
              categories={categoriesOf(data.config)}
            />
          </div>
        </div>
      </main>

      <FloatingActions
        onAdd={() => setIsTransactionFormOpen(true)}
        onCopy={copyPrevious.prepare}
        copyDisabled={hasNothingToCopy || isCopyBlockedByFuture}
        copyTitle={
          hasNothingToCopy
            ? leftForPartner > 0 && viewerRole
              ? `Lo tuyo y lo compartido ya está copiado; lo de ${viewerRole === "person1" ? data.config.person2Name : data.config.person1Name} lo copia al entrar`
              : previousMonthHasContributions
              ? "Ya hay gastos fijos, ingresos y aportaciones este mes"
              : "Ya hay gastos fijos e ingresos este mes"
            : isCopyBlockedByFuture
              ? "No se pueden copiar transacciones a un mes futuro hasta cerrar el informe del mes anterior"
              : previousMonthHasContributions
                ? "Copiar gastos fijos, ingresos y aportaciones del mes anterior"
                : "Copiar gastos fijos e ingresos del mes anterior"
        }
        onSettings={() => setIsSettingsModal(true)}
        onCategories={() => setIsCategoriesOpen(true)}
        onHelp={() => setIsDocumentationModalOpen(true)}
      />

      <ConfirmCopyModal
        isOpen={copyPrevious.isConfirmOpen}
        onClose={copyPrevious.closeConfirm}
        onConfirm={copyPrevious.confirm}
        monthName={getMonthName(selectedMonth)}
        year={selectedYear}
        transactions={copyPrevious.transactionsToCopy}
        isAmountHidden={isAmountHidden}
        {...copyPrevious.counts}
      />

      <CategorySpreadModal
        isOpen={categorySpread !== null}
        onClose={() => setCategorySpread(null)}
        onConfirm={() => {
          if (categorySpread) applyCategoryToName(categorySpread.name, categorySpread.type, categorySpread.categoryId)
          setCategorySpread(null)
        }}
        name={categorySpread?.name ?? ""}
        categoryName={categorySpread ? categoryNameOf(data.config, { categoryId: categorySpread.categoryId }) : ""}
        count={categorySpread?.count ?? 0}
      />

      <PaidReconciliationModal
        isOpen={isPaidReconcileOpen}
        monthName={reconcileLabel.monthName}
        year={reconcileLabel.year}
        expenses={reconcileExpenses}
        onMarkAll={handleReconcileMarkAll}
        onSave={handleReconcileSave}
        isAmountHidden={isAmountHidden}
      />

      <TransactionForm
        isOpen={isTransactionFormOpen}
        onClose={handleCloseTransactionForm}
        onSubmit={handleAddOrUpdateTransaction}
        transaction={editingTransaction || undefined}
        person1Name={data.config.person1Name}
        person2Name={data.config.person2Name}
        singleMode={data.config.singleMode}
        nameSuggestions={nameSuggestions}
        categories={categoriesOf(data.config)}
        minDate={minTransactionDate}
        isDateLocked={isDateLocked}
        viewerRole={viewerRole}
        tagSuggestions={tagSuggestions}
      />

      <PendingAtCloseModal
        isOpen={pendingToClose !== null}
        month={monthToCloseReport}
        year={yearToCloseReport}
        moveTo={pendingMoveTo}
        pending={pendingToClose ?? []}
        onCancel={() => setPendingToClose(null)}
        onConfirm={handlePendingConfirm}
        isAmountHidden={isAmountHidden}
      />

      {isReportModalOpen && (
        <MonthlyReportModal
          isOpen={isReportModalOpen}
          onClose={closeReportModal}
          onSave={handleReportSubmission}
          month={monthToCloseReport}
          year={yearToCloseReport}
          transactions={closingMonthTransactions}
          person1Name={data.config.person1Name}
          person2Name={data.config.person2Name}
          existingReport={getExistingReport(monthToCloseReport, yearToCloseReport)}
          singleMode={data.config.singleMode}
          startAtZero={isTourActive}
          allTransactions={closingTransactions}
          laterSharedReports={laterClosingsToUpdate(monthToCloseReport, yearToCloseReport)}
        />
      )}

      <GoalsModal
        isOpen={isGoalsOpen}
        onClose={() => setIsGoalsOpen(false)}
        summary={goalsSummary}
        tabs={goalTabsFor({
          viewer: viewerRole,
          singleMode: Boolean(data.config.singleMode),
          usesShared: goalsSummary.usesShared,
          person1Name: data.config.person1Name,
          person2Name: data.config.person2Name,
        })}
        onAddGoal={addGoal}
        onUpdateGoal={updateGoal}
        onDeleteGoal={deleteGoal}
        onMoveToGoal={moveToGoal}
      />

      <EventsModal
        isOpen={isEventsOpen}
        onClose={() => setIsEventsOpen(false)}
        events={events}
        person1Name={data.config.person1Name}
        person2Name={data.config.person2Name}
        showPeople={!data.config.singleMode}
        onSelect={showEvent}
      />

      {isCategoriesOpen && (
        <CategoriesModal
          isOpen={isCategoriesOpen}
          onClose={() => setIsCategoriesOpen(false)}
          config={data.config}
          onSave={(categories) => updateConfig({ ...data.config, categories })}
        />
      )}

      {isAnnualSummaryOpen && (
        <AnnualSummaryModal
          isOpen={isAnnualSummaryOpen}
          onClose={() => setIsAnnualSummaryOpen(false)}
          transactions={data.transactions}
          config={data.config}
          currentYear={actualCurrentYear}
        />
      )}

      <BudgetsModal
        isOpen={isBudgetsOpen}
        onClose={() => setIsBudgetsOpen(false)}
        config={data.config}
        monthTransactions={allTransactionsForSelectedMonth}
        allTransactions={data.transactions}
        month={selectedMonth}
        year={selectedYear}
        tabs={budgetTabs}
        initialOwner={budgetCardOwner}
        onSave={(owner, limits) => updateConfig(withBudgets(data.config, owner, limits))}
      />

      {isEvolutionOpen && (
        <EvolutionModal
          isOpen={isEvolutionOpen}
          onClose={() => setIsEvolutionOpen(false)}
          points={evolutionPoints}
          views={evolutionViews}
          view={evolutionView}
          onViewChange={chooseEvolutionView}
          currentYear={actualCurrentYear}
        />
      )}

      <ReportsListModal
        isOpen={isReportsListOpen}
        onClose={() => setIsReportsListOpen(false)}
        reports={data.reports}
        onViewReport={(report) => {
          setIsReportsListOpen(false)
          handleViewReport(report)
        }}
      />

      {selectedReport && (
        <ReportDetailModal
          isOpen={!!selectedReport}
          onClose={() => setSelectedReport(null)}
          report={selectedReport}
          person1Name={data.config.person1Name}
          person2Name={data.config.person2Name}
          singleMode={data.config.singleMode}
          config={data.config}
          hiddenPerson={
            viewerRole && data.config.hideIndividualFromPartner?.[partnerOf(viewerRole)] ? partnerOf(viewerRole) : null
          }
          onDelete={
            selectedReport.id === latestReportId
              ? () => {
                  deleteReport(selectedReport.id)
                  setSelectedReport(null)
                }
              : undefined
          }
        />
      )}

      {isSettingsModalOpen && (
        <SettingsModal
          isOpen={isSettingsModalOpen}
          onClose={() => setIsSettingsModal(false)}
          config={data.config}
          onUpdateConfig={updateConfig}
          appData={data}
          onImportData={handleImportData}
          isCloud={cloudTarget !== null}
          onClearData={handleClearData}
          person2OpenTransactionsCount={countPerson2OpenTransactions(data.transactions, data.reports)}
        />
      )}

      {isAccountModalOpen && (
        <AccountModal
          isOpen={isAccountModalOpen}
          onClose={() => setIsAccountModalOpen(false)}
          session={session}
          householdInfo={householdInfo}
          person1Name={data.config.person1Name}
          person2Name={data.config.person2Name}
          singleMode={data.config.singleMode}
          onRecoveryCode={(code) => {
            setIsAccountModalOpen(false)
            setRecoveryCodeToShow(code)
          }}
          hidesOwnFromPartner={viewerRole ? Boolean(data.config.hideIndividualFromPartner?.[viewerRole]) : false}
          onHideOwnFromPartnerChange={viewerRole ? handleHideOwnFromPartnerChange : undefined}
        />
      )}

      <MasterCheckDialog
        isOpen={isMasterCheckOpen}
        session={session}
        vault={vault}
        onRecoveryCode={setRecoveryCodeToShow}
      />

      <RecoveryCodeDialog
        code={recoveryCodeToShow}
        email={session.user?.email ?? null}
        onClose={() => setRecoveryCodeToShow(null)}
      />

      {isDocumentationModalOpen && (
        <DocumentationModal
          isOpen={isDocumentationModalOpen}
          onClose={() => setIsDocumentationModalOpen(false)}
          person1Name={data.config.person1Name}
          person2Name={data.config.person2Name}
          onStartTour={() => {
            setIsDocumentationModalOpen(false)
            startTour()
          }}
        />
      )}

      {tourSteps && <AppTour steps={tourSteps} onFinish={finishTour} onOpenChange={handleTourOpenChange} />}
      <UpdateNotice />
      <FlashMessage flash={flash} onClose={closeFlash} />
    </div>
    </NonModalContext.Provider>
  )
}
