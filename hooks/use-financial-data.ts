/**
 * @file hooks/use-financial-data.ts
 * @description Este archivo define el hook personalizado `useFinancialData`,
 *              que es el corazón de la gestión de estado de la aplicación.
 *              Encapsula toda la lógica para cargar, guardar, añadir, actualizar,
 *              eliminar transacciones y gestionar informes mensuales.
 *              Los datos se guardan en el almacenamiento local del navegador o, con sesión
 *              iniciada y un hogar, en Firestore (sincronizados entre dispositivos).
 *              Es un Client Component (`"use client"`) porque utiliza hooks de React como `useState` y `useEffect`.
 */

"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { waitForPendingWrites, type Firestore } from "firebase/firestore"
import type { AppData, Transaction, MonthlyReport, AppConfig, TransactionFormData, Goal, GoalOwner } from "@/types"
import { LOCAL_SAVE_ERROR, STORAGE_KEY, loadData, saveData } from "@/lib/storage" // Funciones para interactuar con localStorage.
import { ensureMinAppVersion, subscribeHousehold, writeChanges, type HouseholdInfo } from "@/lib/cloud/repository" // Sincronización con Firestore.
import { APP_VERSION, DATA_MIN_APP_VERSION, isOlderVersion } from "@/lib/app-version" // Compatibilidad de versiones.
import { getErrorMessage } from "@/lib/cloud/auth" // Mensajes de error en español.
import { generateId, calculateReportTotals, parseLocalDate, resolvePaidDate } from "@/lib/utils" // Utilidades para generar IDs, calcular totales, parsear fechas locales y refechar pagos.
import { addMoney, roundMoney } from "@/lib/money" // Redondeo canónico a 2 decimales y suma exacta.
import { isClosingAdjustment } from "@/lib/aggregations" // Ajustes de cierre de mes.
import { adjustmentIdFor, reportIdFor } from "@/lib/dedupe" // Ids fijos por mes del informe y sus ajustes.
import { normalizeName } from "@/lib/categories" // Nombres comparables (sin tildes ni mayúsculas).
import { setDataSnapshot } from "@/lib/error-log" // Copia de los datos para la pantalla de error.

/** Lo que tarda en avisarse de que un cambio sigue sin subirse (lo normal es que suba antes). */
const UNSYNCED_NOTICE_MS = 2000

/** Indica si la transacción es del mes y año dados. */
function isInMonth(t: Transaction, month: number, year: number): boolean {
  const date = parseLocalDate(t.date)
  return date.getMonth() + 1 === month && date.getFullYear() === year
}

/**
 * @interface CloudTarget
 * @description Hogar de Firestore donde se guardan los datos y la clave (desbloqueada) con la
 *              que se cifran y descifran.
 */
export interface CloudTarget {
  db: Firestore
  householdId: string
  dek: CryptoKey
}

/**
 * @function useFinancialData
 * @description Hook personalizado para gestionar todos los datos financieros de la aplicación.
 *              Proporciona funciones para manipular transacciones, informes y configuración,
 *              y persiste los datos en el almacenamiento local del navegador o en la nube.
 *
 *              Cada cambio pasa por `commit`: calcula el estado nuevo a partir del actual
 *              (`dataRef`), lo muestra al momento y lo guarda donde toque. En la nube solo se
 *              envía la diferencia (ver `lib/cloud/diff.ts`) y los cambios del otro dispositivo
 *              o de la pareja llegan por los listeners de Firestore.
 * @param {CloudTarget | null} cloud - Hogar en la nube, o `null` para el modo local.
 * @returns {object} Un objeto que contiene el estado de los datos y funciones para modificarlos.
 * @property {AppData} data - El objeto `AppData` actual que contiene transacciones, informes y configuración.
 * @property {boolean} isLoading - Indica si los datos aún se están cargando (inicialmente `true`).
 * @property {(transaction: TransactionFormData, id?: string) => void} addTransaction - Añade una nueva transacción
 *           (con `id`, ese identificador; si ya existe, no hace nada).
 * @property {(id: string, updates: Partial<Transaction>) => void} updateTransaction - Actualiza una transacción existente.
 * @property {(id: string) => void} deleteTransaction - Elimina una transacción por su ID.
 * @property {(transaction: Transaction) => void} restoreTransaction - Deshace el borrado de una transacción.
 * @property {(config: AppConfig) => void} updateConfig - Actualiza la configuración de la aplicación.
 * @property {(reportBaseData: Omit<MonthlyReport, "id" | "createdAt" | "transactions" | "totalIncome" | "totalExpenses" | "person1Income" | "person2Income" | "person1Expenses" | "person2Expenses">, adjustmentsToCreate: Omit<Transaction, "id" | "createdAt">[], existingReportId?: string) => void} createOrUpdateReport - Crea un nuevo informe mensual o actualiza uno existente, incluyendo la creación de transacciones de ajuste.
 * @property {(month: number, year: number) => Transaction[]} getTransactionsForMonth - Obtiene todas las transacciones para un mes y año específicos.
 * @property {(month: number, year: number) => MonthlyReport | undefined} getExistingReport - Obtiene un informe mensual existente para un mes y año específicos.
 * @property {(newData: AppData) => void} replaceAllData - Reemplaza todos los datos de la aplicación (útil para importar o cargar datos de prueba).
 * @property {HouseholdInfo | null} householdInfo - Miembros del hogar en la nube (`null` en local).
 * @property {string | null} syncError - Último error de sincronización con la nube.
 * @property {boolean} hasUnsyncedChanges - Hay cambios guardados aquí que aún no se han subido a la nube.
 *
 * @param {CloudTarget | null} cloud - Hogar en la nube (o `null` para guardar en local).
 * @param {AppData | null} demoData - Datos ficticios del tour de bienvenida. Mientras se pasan, la
 *        app los muestra en lugar de los reales y NO se guarda nada (ni en local ni en la nube).
 * @param {AppData | null} emulatorData - Datos de partida del emulador (3.18.0). Con ellos, la app
 *        trabaja en memoria: los cambios se ven pero no se guardan nunca (ni en local ni en la nube).
 */
export function useFinancialData(
  cloud: CloudTarget | null = null,
  demoData: AppData | null = null,
  emulatorData: AppData | null = null,
) {
  /**
   * `useState` para almacenar todos los datos de la aplicación.
   * Se arranca con los datos de localStorage; en modo nube los sustituye el primer snapshot.
   */
  const [data, setData] = useState<AppData>(() => loadData())
  // Copia síncrona del estado: varios cambios seguidos (p. ej. copiar gastos fijos) encadenan
  // sobre el último estado sin esperar a que React vuelva a renderizar.
  const dataRef = useRef(data)
  // Lo que ve la app: los datos ficticios del tour o los reales.
  const visibleData = demoData ?? data
  // Copia síncrona para `commit` (estable): con el tour activo no se guarda ningún cambio.
  const isDemoRef = useRef(false)
  isDemoRef.current = demoData !== null
  const [householdInfo, setHouseholdInfo] = useState<HouseholdInfo | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  // Error al abrir el hogar ANTES de tener sus datos (3.1.0): en `data` quedarían los de otro sitio
  // (los locales o los del hogar anterior), así que la app no los enseña ni deja guardar nada.
  const [loadError, setLoadError] = useState<string | null>(null)
  const loadErrorRef = useRef<string | null>(null)
  // Origen de los datos que hay ahora mismo en `data` ("local" o el id del hogar).
  const dataSourceRef = useRef<string | null>(null)

  // El emulador va siempre en memoria, aunque hubiera un hogar.
  const db = emulatorData ? null : (cloud?.db ?? null)
  const householdId = emulatorData ? null : (cloud?.householdId ?? null)
  const dek = emulatorData ? null : (cloud?.dek ?? null)
  // Copia síncrona para `commit` (estable): en el emulador, los cambios no se guardan.
  const isEmulatorRef = useRef(false)
  isEmulatorRef.current = emulatorData !== null
  // Dónde se guarda cada cambio; se actualiza al cambiar de modo.
  const targetRef = useRef<CloudTarget | null>(null)

  // Cifrar es asíncrono: las escrituras van en cola para que lleguen a Firestore en orden.
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  // Mientras hay escrituras cifrándose, los snapshots aún no las incluyen: se aparcan y se
  // aplica el último cuando la cola se vacía (si no, un cambio se vería desaparecer y volver).
  const pendingWritesRef = useRef(0)
  const stashedSnapshotRef = useRef<{ data: AppData; info: HouseholdInfo } | null>(null)

  // Cambios sin subir (3.18.2): se espera a Firestore tras cada escritura y al abrir el hogar (puede
  // quedar algo de otra vez). Solo se enseña si tarda, para que el icono no parpadee en cada cambio.
  const [hasUnsyncedChanges, setHasUnsyncedChanges] = useState(false)
  const syncCheckRef = useRef(0)
  const checkSynced = useCallback((firestore: CloudTarget["db"]) => {
    const check = ++syncCheckRef.current
    const isLatest = () => check === syncCheckRef.current
    const timer = setTimeout(() => isLatest() && setHasUnsyncedChanges(true), UNSYNCED_NOTICE_MS)
    waitForPendingWrites(firestore)
      .catch(() => undefined) // Cambió la sesión: ya no hay nada que esperar.
      .then(() => {
        clearTimeout(timer)
        if (isLatest()) setHasUnsyncedChanges(false)
      })
  }, [])

  // Origen pedido ("local" o el id del hogar) y origen cuyos datos ya están en `data`.
  // Se compara en el mismo render: al cambiar de origen, `isLoading` es `true` desde el primer
  // render, sin esperar a un efecto (así nadie trabaja con los datos del origen anterior).
  const source = emulatorData ? "emulator" : (householdId ?? "local")
  const [loadedSource, setLoadedSource] = useState<string | null>(null)
  const isLoading = loadedSource !== source

  /**
   * `useEffect` que conecta con el origen de los datos: localStorage o el hogar en Firestore.
   * Se vuelve a ejecutar al iniciar o cerrar sesión y al entrar o salir de un hogar.
   */
  useEffect(() => {
    setSyncError(null)
    setLoadError(null)
    loadErrorRef.current = null
    syncCheckRef.current += 1
    setHasUnsyncedChanges(false)

    // Error de este hogar: bloquea si aún no hay datos suyos; si ya los hay, se avisa sin bloquear.
    const reportError = (message: string) => {
      setSyncError(message)
      if (dataSourceRef.current !== householdId) {
        loadErrorRef.current = message
        setLoadError(message)
      }
    }

    if (emulatorData) {
      // Emulador: sus datos, en memoria. Ni se lee ni se escribe nada de este navegador ni de la nube.
      targetRef.current = null
      dataRef.current = emulatorData
      dataSourceRef.current = "emulator"
      setData(emulatorData)
      setHouseholdInfo(null)
      setLoadedSource("emulator")
      return
    }

    if (!db || !householdId || !dek) {
      // Modo local: los datos de este navegador, como siempre.
      targetRef.current = null
      const local = loadData()
      dataRef.current = local
      dataSourceRef.current = "local"
      setData(local)
      setHouseholdInfo(null)
      setLoadedSource("local")
      // Otra pestaña de este navegador ha guardado (3.1.1): se cargan sus datos. Antes cada pestaña
      // guardaba su estado entero y la última pisaba los cambios de la otra.
      const onStorage = (event: StorageEvent) => {
        if (event.key !== null && event.key !== STORAGE_KEY) return
        const fresh = loadData()
        dataRef.current = fresh
        setData(fresh)
      }
      window.addEventListener("storage", onStorage)
      return () => window.removeEventListener("storage", onStorage)
    }

    // Modo nube: se espera al primer snapshot completo (y descifrado) del hogar.
    targetRef.current = { db, householdId, dek }
    pendingWritesRef.current = 0
    stashedSnapshotRef.current = null
    checkSynced(db)
    return subscribeHousehold(
      db,
      householdId,
      dek,
      (cloudData, info) => {
        if (pendingWritesRef.current > 0) {
          stashedSnapshotRef.current = { data: cloudData, info }
          return
        }
        dataRef.current = cloudData
        dataSourceRef.current = householdId
        setData(cloudData)
        setHouseholdInfo(info)
        setLoadedSource(householdId)
      },
      () => {
        setHouseholdInfo(null)
        reportError("Ya no tienes acceso a este hogar. Sal del hogar desde tu cuenta para seguir.")
        setLoadedSource(householdId)
      },
      (error) => {
        console.error("Error syncing household:", error)
        reportError(getErrorMessage(error))
        setLoadedSource(householdId)
      },
    )
  }, [db, householdId, dek, emulatorData, checkSynced])

  // Versión mínima del hogar (3.1.0): si está por debajo de la que necesitan los datos actuales, la
  // sube (una vez por hogar). Una app que se ha quedado atrás no la toca: se bloquea en la página.
  const minVersionCheckedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!db || !householdId || !householdInfo || minVersionCheckedRef.current === householdId) return
    minVersionCheckedRef.current = householdId
    const current = householdInfo.minAppVersion
    if (isOlderVersion(APP_VERSION, DATA_MIN_APP_VERSION)) return
    if (current && !isOlderVersion(current, DATA_MIN_APP_VERSION)) return
    ensureMinAppVersion(db, householdId, DATA_MIN_APP_VERSION).catch((error) =>
      console.error("Error updating the minimum app version:", error),
    )
  }, [db, householdId, householdInfo])

  /**
   * @function commit
   * @description Aplica un cambio: calcula el estado nuevo, lo muestra y lo guarda.
   *              El cálculo va fuera del actualizador de `setData` para que se haga una sola
   *              vez (en modo estricto, React ejecuta los actualizadores dos veces y se
   *              generarían IDs distintos).
   * @param {(prev: AppData) => AppData} compute - Función pura que devuelve el estado nuevo.
   */
  const commit = useCallback((compute: (prev: AppData) => AppData) => {
    if (isDemoRef.current) return // Tour: los datos son ficticios y nunca se guardan.
    if (loadErrorRef.current) return // Hogar sin cargar: no se guarda nada (ver `loadError`).
    const prev = dataRef.current
    const next = compute(prev)
    if (next === prev) return
    dataRef.current = next
    setData(next)
    if (isEmulatorRef.current) return // Emulador: el cambio se ve, pero no se guarda.

    const target = targetRef.current
    if (!target) {
      // Modo local: localStorage. Si no se puede guardar, se avisa (antes solo iba a la consola).
      const saved = saveData(next)
      setSyncError((current) => (saved ? (current === LOCAL_SAVE_ERROR ? null : current) : LOCAL_SAVE_ERROR))
      return
    }
    // Modo nube: se cifra y se envía la diferencia, en cola para respetar el orden.
    // Sin conexión, el cambio queda guardado en la caché de Firestore y se envía al volver la red.
    pendingWritesRef.current += 1
    let changed = false
    writeQueueRef.current = writeQueueRef.current
      .then(async () => {
        const result = await writeChanges(target.db, target.householdId, target.dek, prev, next)
        changed = result.changed
        if (targetRef.current === target) checkSynced(target.db)
        const { acknowledged } = result
        acknowledged.catch((error) => {
          console.error("Error saving to the cloud:", error)
          setSyncError(getErrorMessage(error))
        })
      })
      .catch((error) => {
        console.error("Error encrypting changes:", error)
        setSyncError(getErrorMessage(error))
      })
      .finally(() => {
        pendingWritesRef.current -= 1
        if (pendingWritesRef.current > 0 || targetRef.current !== target) return
        // Cola vacía. Si la última escritura cambió algo, el snapshot aparcado es anterior a ella:
        // se descarta, porque Firestore enseguida emite uno nuevo que ya lo incluye todo.
        // Si no cambió nada, no llegará otro: se aplica el aparcado (trae cambios remotos).
        const stashed = stashedSnapshotRef.current
        stashedSnapshotRef.current = null
        if (stashed && !changed) {
          dataRef.current = stashed.data
          dataSourceRef.current = target.householdId
          setData(stashed.data)
          setHouseholdInfo(stashed.info)
        }
      })
  }, [])

  /**
   * @function addTransaction
   * @description Añade una nueva transacción al estado de la aplicación y la guarda.
   *              Utiliza `useCallback` para memorizar la función y evitar recrearla en cada render.
   * @param {TransactionFormData} transaction - Los datos de la nueva transacción desde el formulario.
   */
  const addTransaction = useCallback((transaction: TransactionFormData, id?: string) => {
    commit((prevData) => {
      // Un identificador fijo (copias del mes, 3.21.0) que ya está: la transacción ya existe.
      if (id !== undefined && prevData.transactions.some((t) => t.id === id)) return prevData
      // Crea un nuevo objeto de transacción con un ID y fecha de creación.
      const newTransaction: Transaction = {
        ...transaction,
        id: id ?? generateId(), // Genera un ID único.
        amount: roundMoney(transaction.amount), // Ningún importe entra con más de 2 decimales.
        createdAt: new Date().toISOString(), // Fecha de creación en formato ISO.
        nonComputable: transaction.nonComputable || false, // Asegura que siempre tenga un valor booleano
        paid: false, // Los gastos nuevos nacen sin pagar.
      }
      // Crea un nuevo estado de datos, añadiendo la nueva transacción al principio del array.
      const newData = {
        ...prevData,
        transactions: [newTransaction, ...prevData.transactions],
      }
      return newData // Devuelve el nuevo estado.
    })
  }, [commit]) // `commit` es estable: la función no cambia entre renders.

  /**
   * @function updateTransaction
   * @description Actualiza una transacción existente por su ID.
   * @param {string} id - El ID de la transacción a actualizar.
   * @param {Partial<Transaction>} updates - Un objeto con las propiedades a actualizar.
   */
  const updateTransaction = useCallback((id: string, updates: Partial<Transaction>) => {
    commit((prevData) => {
      // NOTA: esta función no gestiona `paid`. Para marcar o desmarcar usa
      // `setTransactionsPaid`, que además aplica la regla de refechado.
      const safeUpdates =
        updates.amount === undefined ? updates : { ...updates, amount: roundMoney(updates.amount) }

      // Mapea las transacciones, actualizando la que coincide con el ID.
      const newData = {
        ...prevData,
        transactions: prevData.transactions.map((t) => (t.id === id ? { ...t, ...safeUpdates } : t)),
      }
      return newData
    })
  }, [commit])

  /**
   * @function setTransactionsPaid
   * @description Marca (o desmarca) como pagadas varias transacciones a la vez, en un solo guardado.
   *              Es el ÚNICO punto del código autorizado a escribir `paid`: lo usan tanto el
   *              toggle individual de la tabla como la reconciliación de cierre de mes.
   *
   *              EFECTO SOBRE `date`: al marcar como pagado, y SOLO en la transición
   *              `no pagado -> pagado`, la transacción se refecha con `resolvePaidDate`
   *              (hoy si es del mes en curso, el último día de su mes en cualquier otro caso).
   *              El MES nunca cambia.
   *
   *              Por qué solo en la transición: el modal de cierre premarca los gastos que ya
   *              estaban pagados, así que refechar siempre que `paid === true` sobrescribiría
   *              la fecha real de un gasto que el usuario ya marcó dentro de su mes (un pago
   *              del día 10 pasaría a día 31 sin que él hiciera nada). Además hace la
   *              operación idempotente.
   *
   *              Desmarcar NO toca la fecha: al volver a marcar será otra transición y se
   *              recalculará entonces.
   * @param {string[]} ids - IDs de las transacciones a actualizar.
   * @param {boolean} paid - Estado de pagado a aplicar.
   */
  const setTransactionsPaid = useCallback((ids: string[], paid: boolean) => {
    const idSet = new Set(ids)
    commit((prevData) => {
      // Un único "hoy" para todo el lote: un lote que cruce la medianoche no se parte en dos fechas.
      const today = new Date()

      const newData = {
        ...prevData,
        transactions: prevData.transactions.map((t) => {
          if (!idSet.has(t.id)) return t
          // `paid` solo tiene sentido en gastos y aportaciones ("enviada"); un ingreso jamás se refecha.
          if (t.type !== "expense" && t.type !== "contribution") return t
          // Desmarcar: la fecha se queda como está.
          if (!paid) return t.paid ? { ...t, paid: false } : t
          // Ya estaba pagado: no se refecha (ver nota de arriba).
          if (t.paid) return t
          // Transición no pagado -> pagado: única rama que escribe `date`.
          return { ...t, paid: true, date: resolvePaidDate(t.date, today) }
        }),
      }
      return newData
    })
  }, [commit])

  /**
   * @function deleteTransaction
   * @description Elimina una transacción por su ID.
   * @param {string} id - El ID de la transacción a eliminar.
   */
  const deleteTransaction = useCallback((id: string) => {
    commit((prevData) => {
      // Filtra las transacciones, excluyendo la que coincide con el ID.
      const newData = {
        ...prevData,
        transactions: prevData.transactions.filter((t) => t.id !== id),
      }
      return newData
    })
  }, [commit])

  /**
   * @function restoreTransaction
   * @description Deshace un borrado (3.19.0): vuelve a poner la transacción tal como estaba, con su mismo
   *              id. Si ya está (p. ej. se ha pulsado dos veces), no hace nada.
   * @param {Transaction} transaction - La transacción borrada.
   */
  const restoreTransaction = useCallback((transaction: Transaction) => {
    commit((prevData) =>
      prevData.transactions.some((t) => t.id === transaction.id)
        ? prevData
        : { ...prevData, transactions: [transaction, ...prevData.transactions] },
    )
  }, [commit])

  /**
   * @function updateConfig
   * @description Actualiza la configuración de la aplicación.
   * @param {AppConfig} config - El nuevo objeto de configuración.
   */
  const updateConfig = useCallback((config: AppConfig) => {
    commit((prevData) => {
      const newData = {
        ...prevData,
        config, // Actualiza el objeto de configuración.
      }
      return newData
    })
  }, [commit])

  /**
   * @function createOrUpdateReport
   * @description Crea un nuevo informe mensual o actualiza uno existente.
   *              Esta función es "atómica": primero añade las transacciones de ajuste,
   *              luego recalcula los totales del informe basándose en todas las transacciones
   *              del mes (incluyendo los ajustes), y finalmente guarda el informe.
   * @param {Omit<MonthlyReport, "id" | "createdAt" | "transactions" | "totalIncome" | "totalExpenses" | "person1Income" | "person2Income" | "person1Expenses" | "person2Expenses">} reportBaseData - Datos base del informe (sin ID, createdAt, transactions ni totales calculados).
   * @param {Omit<Transaction, "id" | "createdAt">[]} adjustmentsToCreate - Array de transacciones de ajuste a añadir.
   * @param {string} [existingReportId] - ID del informe existente si se está actualizando.
   */
  const createOrUpdateReport = useCallback(
    (
      reportBaseData: Omit<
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
      adjustmentsToCreate: Omit<Transaction, "id" | "createdAt">[],
      existingReportId?: string,
    ) => {
      commit((prevData) => {
        // 1. Crea nuevas transacciones de ajuste con IDs y fechas de creación.
        // Ids fijos por mes y dueño (ver `lib/dedupe.ts`): dos cierres a la vez no duplican nada.
        const { month, year } = reportBaseData
        const newAdjustmentTransactions: Transaction[] = adjustmentsToCreate.map((adj) => ({
          ...adj,
          id: adjustmentIdFor(month, year, adj.owner),
          amount: roundMoney(adj.amount), // El ajuste es un valor derivado: se persiste ya redondeado.
          createdAt: new Date().toISOString(),
        }))

        // 2. Los ajustes de un cierre anterior de este mes se SUSTITUYEN por los nuevos (el modal
        //    los calcula sin ellos). Las nuevas van al principio, como las más recientes.
        const withoutOldAdjustments = prevData.transactions.filter(
          (t) => !(isClosingAdjustment(t) && isInMonth(t, month, year)),
        )
        const allTransactions = [...newAdjustmentTransactions, ...withoutOldAdjustments]

        // 3. Obtiene TODAS las transacciones para el mes del informe de la lista *recién actualizada*.
        const finalReportTransactions = allTransactions.filter((t) => isInMonth(t, month, year))

        // 4. RECALCULA los totales del informe basándose en `finalReportTransactions`.
        //    Esto asegura que los ajustes recién añadidos se incluyan en los totales del informe.
        const finalCalculations = calculateReportTotals(finalReportTransactions)

        // El informe del mes, si ya existe (aunque la pantalla no lo supiera): se actualiza, no se duplica.
        const reportIdToUpdate =
          existingReportId ?? prevData.reports.find((r) => r.month === month && r.year === year)?.id

        let finalReportsList: MonthlyReport[]
        if (reportIdToUpdate) {
          // Si existe un ID de informe, actualiza el informe existente.
          const updatedReport: MonthlyReport = {
            ...reportBaseData,
            ...finalCalculations, // Usa los totales recién recalculados.
            transactions: finalReportTransactions, // Incluye todas las transacciones del mes.
            id: reportIdToUpdate,
            // Mantiene la fecha de creación original si el informe ya existía.
            createdAt: prevData.reports.find((r) => r.id === reportIdToUpdate)?.createdAt || new Date().toISOString(),
          }
          finalReportsList = prevData.reports.map((r) => (r.id === reportIdToUpdate ? updatedReport : r))
        } else {
          // Si no hay ID, crea un nuevo informe.
          const newReport: MonthlyReport = {
            ...reportBaseData,
            ...finalCalculations, // Usa los totales recién recalculados.
            transactions: finalReportTransactions, // Incluye todas las transacciones del mes.
            id: reportIdFor(month, year), // Id fijo por mes (ver `lib/dedupe.ts`).
            createdAt: new Date().toISOString(),
          }
          finalReportsList = [newReport, ...prevData.reports] // Añade el nuevo informe al principio.
        }

        // 5. Construye el objeto de estado final y completo.
        const newData: AppData = {
          ...prevData,
          transactions: allTransactions, // Actualiza la lista global de transacciones.
          reports: finalReportsList, // Actualiza la lista global de informes.
        }

        // 6. Devuelve el estado nuevo (`commit` lo guarda).
        return newData
      })
    },
    [commit], // `commit` es estable: la función no cambia entre renders.
  )

  /**
   * @function getTransactionsForMonth
   * @description Filtra y devuelve todas las transacciones que pertenecen a un mes y año específicos.
   * @param {number} month - El mes (1-12).
   * @param {number} year - El año.
   * @returns {Transaction[]} Un array de transacciones para el mes y año dados.
   */
  const getTransactionsForMonth = useCallback(
    (month: number, year: number) => {
      return visibleData.transactions.filter((t) => {
        const transactionDate = parseLocalDate(t.date)
        return transactionDate.getMonth() + 1 === month && transactionDate.getFullYear() === year
      })
    },
    [visibleData.transactions], // Dependencia: se ejecuta si la lista de transacciones cambia.
  )

  /**
   * @function getExistingReport
   * @description Busca y devuelve un informe mensual existente para un mes y año específicos.
   * @param {number} month - El mes (1-12).
   * @param {number} year - El año.
   * @returns {MonthlyReport | undefined} El informe encontrado o `undefined` si no existe.
   */
  const getExistingReport = useCallback(
    (month: number, year: number) => {
      return visibleData.reports.find((r) => r.month === month && r.year === year)
    },
    [visibleData.reports], // Dependencia: se ejecuta si la lista de informes cambia.
  )

  /**
   * @function replaceAllData
   * @description Reemplaza completamente todos los datos de la aplicación con un nuevo objeto `AppData`.
   *              Útil para funciones de importación o carga de datos de prueba.
   * @param {AppData} newData - El nuevo objeto `AppData` que reemplazará los datos actuales.
   */
  const replaceAllData = useCallback(
    (newData: AppData) => {
      commit(() => newData)
    },
    [commit],
  )

  // Devuelve el estado y las funciones para que los componentes puedan utilizarlos.
  /**
   * @function applyCategoryToName
   * @description Pone la categoría a todas las transacciones del mismo tipo y nombre que aún no
   *              tengan ninguna (también a sus copias dentro de los informes cerrados, para que su
   *              gráfico por categoría quede completo). No toca nada más.
   */
  const applyCategoryToName = useCallback(
    (name: string, type: Transaction["type"], categoryId: string) => {
      commit((prevData) => {
        const target = normalizeName(name)
        const matches = (t: Transaction) =>
          t.type === type && !t.categoryId && !isClosingAdjustment(t) && normalizeName(t.name) === target
        const ids = new Set(prevData.transactions.filter(matches).map((t) => t.id))
        if (ids.size === 0) return prevData
        const fix = (t: Transaction) => (ids.has(t.id) ? { ...t, categoryId } : t)
        return {
          ...prevData,
          transactions: prevData.transactions.map(fix),
          reports: prevData.reports.map((r) =>
            r.transactions.some((t) => ids.has(t.id)) ? { ...r, transactions: r.transactions.map(fix) } : r,
          ),
        }
      })
    },
    [commit],
  )

  /**
   * @function deleteReport
   * @description Borra un informe y las transacciones de ajuste de su cierre: el mes vuelve a
   *              quedar abierto, como antes de cerrarlo.
   * @param {string} reportId - El ID del informe.
   */
  const deleteReport = useCallback(
    (reportId: string) => {
      commit((prevData) => {
        const report = prevData.reports.find((r) => r.id === reportId)
        if (!report) return prevData
        return {
          ...prevData,
          transactions: prevData.transactions.filter(
            (t) => !(isClosingAdjustment(t) && isInMonth(t, report.month, report.year)),
          ),
          reports: prevData.reports.filter((r) => r.id !== reportId),
        }
      })
    },
    [commit],
  )

  // --- Metas de ahorro (3.3.0, ver `lib/goals.ts`) -------------------------------------------
  // Lo único que se guarda de una meta es su nombre, objetivo y lo asignado; lo demás se calcula.
  // El límite de lo que se puede asignar (lo sin asignar) lo comprueba la ventana de metas.

  const updateGoals = useCallback(
    (change: (goals: Goal[]) => Goal[]) => commit((prevData) => ({ ...prevData, goals: change(prevData.goals ?? []) })),
    [commit],
  )

  /** Crea una meta vacía (sin dinero asignado). */
  const addGoal = useCallback(
    (name: string, owner: GoalOwner, target?: number) => {
      const now = new Date().toISOString()
      updateGoals((goals) => [
        ...goals,
        {
          id: generateId(),
          name: name.trim(),
          owner,
          allocated: 0,
          ...(target && target > 0 && { target: roundMoney(target) }),
          lastFundedAt: now,
          createdAt: now,
        },
      ])
    },
    [updateGoals],
  )

  /** Cambia el nombre o el objetivo (sin objetivo: `undefined`). */
  const updateGoal = useCallback(
    (id: string, changes: { name: string; target?: number }) =>
      updateGoals((goals) =>
        goals.map((g) => {
          if (g.id !== id) return g
          const { target: _target, ...rest } = g
          return {
            ...rest,
            name: changes.name.trim(),
            ...(changes.target && changes.target > 0 && { target: roundMoney(changes.target) }),
          }
        }),
      ),
    [updateGoals],
  )

  /** Borra una meta: su dinero vuelve a «Sin asignar». */
  const deleteGoal = useCallback((id: string) => updateGoals((goals) => goals.filter((g) => g.id !== id)), [updateGoals])

  /**
   * Mueve dinero entre «Sin asignar» y una meta: positivo, a la meta (y pasa a ser la más reciente,
   * la primera en bajar si un mes va en negativo); negativo, de vuelta a «Sin asignar».
   */
  const moveToGoal = useCallback(
    (id: string, amount: number) =>
      updateGoals((goals) =>
        goals.map((g) =>
          g.id !== id
            ? g
            : {
                ...g,
                allocated: Math.max(0, addMoney(g.allocated, amount)),
                ...(amount > 0 && { lastFundedAt: new Date().toISOString() }),
              },
        ),
      ),
    [updateGoals],
  )

  // Copia para la pantalla de error (ver `lib/error-log.ts`): los datos reales, nunca los del tour
  // ni los de otro sitio mientras el hogar no se ha podido abrir.
  useEffect(() => {
    setDataSnapshot(loadError ? null : data)
  }, [data, loadError])

  return {
    data: visibleData,
    isLoading,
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
  }
}
