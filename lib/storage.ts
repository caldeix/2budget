/**
 * @file lib/storage.ts
 * @description Este archivo contiene funciones para interactuar con el almacenamiento local (localStorage)
 *              del navegador. Es responsable de cargar, guardar, exportar, importar y borrar
 *              todos los datos de la aplicación (transacciones, informes, configuración).
 *              Utiliza JSON para serializar y deserializar los datos.
 */

import type { AppData, AppConfig, Goal, MonthlyReport, Transaction } from "@/types"
import { DEFAULT_CATEGORIES } from "@/lib/categories" // Categorías iniciales.
import { normalizePercentage, roundMoney } from "@/lib/money" // Normalización monetaria.
import { createRoundingAdjustmentsForClosedReports, getTodayDate } from "@/lib/utils" // Corrección de céntimos (v3) y fecha local.
import { dedupeAppData } from "@/lib/dedupe" // Un informe por mes y una transacción por id.
import { validateImportedData } from "@/lib/validate-data" // Comprobación de los archivos importados.
import { cleanTag } from "@/lib/tags" // Etiquetas de evento.

/**
 * @constant {string} STORAGE_KEY
 * @description Clave utilizada para almacenar los datos de la aplicación en localStorage.
 */
export const STORAGE_KEY = "financial-manager-data"

/** Donde se aparta lo guardado si no se puede leer, para que el siguiente guardado no lo pise (3.19.0). */
const UNREADABLE_KEY = "2budget:unreadable-data"

/**
 * Versión del esquema de datos persistido.
 * v2 = todos los importes redondeados a 2 decimales y porcentajes coherentes.
 * v3 = meses cerrados con el reparto antiguo corregidos con ajustes de céntimo (v1.4.5).
 *
 * La versión es solo una marca de "ya reescrito", NO un requisito de corrección: la
 * normalización en lectura se aplica siempre y es idempotente, así que un JSON antiguo
 * importado mañana queda igual de protegido. Solo evita el guardado redundante en cada arranque.
 */
export const DATA_VERSION = 3

/**
 * @constant {AppConfig} defaultConfig
 * @description Configuración por defecto de la aplicación si no se encuentra ninguna en localStorage.
 */
export const defaultConfig: AppConfig = {
  person1Name: "Persona 1",
  person2Name: "Persona 2",
  singleMode: false,
  categories: DEFAULT_CATEGORIES,
}

/**
 * @constant {AppData} defaultData
 * @description Estructura de datos por defecto de la aplicación si no se encuentra ninguna en localStorage.
 */
const defaultData: AppData = {
  transactions: [],
  reports: [],
  config: defaultConfig,
  goals: [],
}

/**
 * @function ownerForShare
 * @description Propietario efectivo de una transacción: un reparto "Ambos" con el 100% para una
 *              persona pasa a ser individual de esa persona (y el 0%, de la otra). Así no se ve
 *              "Luis (100%) Ana (0%)" y la privacidad en pareja la trata como individual.
 */
export function ownerForShare(owner: Transaction["owner"], person1Percentage: number): Transaction["owner"] {
  if (owner !== "both") return owner
  if (person1Percentage >= 100) return "person1"
  if (person1Percentage <= 0) return "person2"
  return "both"
}

/**
 * @function normalizeTransaction
 * @description Rellena campos que pueden faltar en transacciones antiguas o importadas,
 *              garantizando un valor por defecto consistente (evita discrepancias tipo/runtime).
 * @param {Transaction} t - La transacción a normalizar.
 * @returns {Transaction} La transacción con los campos garantizados.
 */
export function normalizeTransaction(t: Transaction): Transaction {
  // Una aportación es siempre de una sola persona (quien la envía), sin categoría y computable.
  // Un "both" solo puede llegar de un JSON importado: se queda con quien tenga el % mayor.
  if (t.type === "contribution") {
    // Sin la clave `categoryId` (no un `undefined`): una aportación no tiene categoría.
    const { categoryId: _categoryId, tag: _tag, ...rest } = t
    const owner =
      t.owner === "person1" || t.owner === "person2"
        ? t.owner
        : normalizePercentage(t.person1Percentage ?? 50) >= 50
          ? "person1"
          : "person2"
    return {
      ...rest,
      category: "contribution",
      owner,
      amount: roundMoney(t.amount),
      person1Percentage: owner === "person1" ? 100 : 0,
      person2Percentage: owner === "person1" ? 0 : 100,
      nonComputable: false,
      paid: Boolean(t.paid),
    }
  }

  // El porcentaje de la Persona 2 se deriva del de la Persona 1 para que un dato
  // incoherente (p. ej. 30/60) no rompa el cuadre de los repartos.
  const rawPercentage = normalizePercentage(t.person1Percentage ?? 50)
  // "Ambos" con el 100% para uno es, en realidad, individual de esa persona (ver `ownerForShare`),
  // y un individual lleva siempre el 100% (o el 0%): el reparto se guardaba a 50/50 en versiones antiguas.
  const owner = ownerForShare(t.owner, rawPercentage)
  const person1Percentage = owner === "person1" ? 100 : owner === "person2" ? 0 : rawPercentage
  // Etiqueta de evento (3.10.0): limpia, y nunca en gastos fijos.
  const { tag: _tag, ...withoutTag } = t
  const tag = cleanTag(t)
  return {
    ...withoutTag,
    ...(tag && { tag }),
    owner,
    amount: roundMoney(t.amount),
    person1Percentage,
    person2Percentage: 100 - person1Percentage,
    nonComputable: Boolean(t.nonComputable),
    paid: Boolean(t.paid),
  }
}

/**
 * @function normalizeReport
 * @description Normaliza los importes de un informe archivado. Se redondea campo a campo y
 *              NO se recalcula desde sus transacciones: un informe es el documento de lo que
 *              se cerró en su día, y recalcularlo podría mover cifras históricas de forma no
 *              acotada si los datos antiguos eran incoherentes. El redondeo campo a campo
 *              nunca mueve un valor más de medio céntimo.
 * @param {MonthlyReport} r - El informe a normalizar.
 * @returns {MonthlyReport} El informe con todos sus importes a 2 decimales.
 */
export function normalizeReport(r: MonthlyReport): MonthlyReport {
  return {
    ...r,
    person1RealMoney: roundMoney(r.person1RealMoney),
    person2RealMoney: roundMoney(r.person2RealMoney),
    person1Adjustment: roundMoney(r.person1Adjustment),
    person2Adjustment: roundMoney(r.person2Adjustment),
    totalIncome: roundMoney(r.totalIncome),
    totalExpenses: roundMoney(r.totalExpenses),
    person1Income: roundMoney(r.person1Income),
    person2Income: roundMoney(r.person2Income),
    person1Expenses: roundMoney(r.person1Expenses),
    person2Expenses: roundMoney(r.person2Expenses),
    // Los campos de la compartida solo existen en meses que la usan: no se inventan ceros.
    ...(r.sharedRealMoney !== undefined && { sharedRealMoney: roundMoney(r.sharedRealMoney) }),
    ...(r.sharedAdjustment !== undefined && { sharedAdjustment: roundMoney(r.sharedAdjustment) }),
    transactions: Array.isArray(r.transactions) ? r.transactions.map(normalizeTransaction) : [],
  }
}

/**
 * @function normalizeGoal
 * @description Importes de una meta a 2 decimales y sin objetivo si no es positivo (3.3.0).
 */
export function normalizeGoal(g: Goal): Goal {
  const target = typeof g.target === "number" && g.target > 0 ? roundMoney(g.target) : undefined
  return {
    id: g.id,
    name: g.name.trim(),
    owner: g.owner,
    allocated: Math.max(0, roundMoney(g.allocated)),
    ...(target !== undefined && { target }),
    lastFundedAt: g.lastFundedAt || g.createdAt,
    createdAt: g.createdAt,
  }
}

/**
 * @function loadData
 * @description Carga los datos de la aplicación desde localStorage.
 *              Si no hay datos guardados o hay un error, devuelve los datos por defecto.
 *              Realiza una fusión superficial para asegurar que la estructura de datos sea completa.
 * @returns {AppData} Los datos de la aplicación cargados o los valores por defecto.
 */
export function loadData(): AppData {
  // Comprueba si el código se está ejecutando en el lado del cliente (en el navegador).
  // `localStorage` solo está disponible en el navegador.
  if (typeof window === "undefined") return defaultData

  let stored: string | null = null
  try {
    // Intenta obtener los datos del localStorage usando la clave definida.
    stored = localStorage.getItem(STORAGE_KEY)
    // Si no hay datos almacenados, devuelve los datos por defecto.
    if (!stored) return defaultData

    // Parsea la cadena JSON almacenada a un objeto AppData.
    const data = JSON.parse(stored) as AppData
    /**
     * Realiza una fusión de los datos cargados con los datos por defecto.
     * Esto asegura que si se añaden nuevas propiedades a la estructura de `AppData`
     * en futuras versiones, los datos antiguos sigan siendo compatibles y tengan valores por defecto.
     * La configuración también se fusiona para mantener los nombres personalizados.
     */
    const normalized: AppData = dedupeAppData({
      ...defaultData, // Empieza con la estructura por defecto
      ...data, // Sobrescribe con los datos cargados
      version: DATA_VERSION,
      // Normaliza cada transacción para garantizar campos por defecto en datos antiguos.
      transactions: Array.isArray(data.transactions) ? data.transactions.map(normalizeTransaction) : [],
      reports: Array.isArray(data.reports) ? data.reports.map(normalizeReport) : [],
      config: { ...defaultConfig, ...data.config }, // Fusiona la configuración
      goals: Array.isArray(data.goals) ? data.goals.map(normalizeGoal) : [],
    })

    // Migración de un solo disparo: deja el localStorage ya limpio y evita repetir la
    // reescritura en cada arranque. La app es correcta aunque esto no llegue a ejecutarse,
    // porque la normalización en lectura de arriba se aplica siempre.
    if (data.version !== DATA_VERSION) {
      // A diferencia de la normalización, esta corrección añade transacciones y solo se
      // aplica una vez, al pasar de un esquema anterior a v3.
      if ((data.version ?? 0) < 3) {
        normalized.transactions = [...createRoundingAdjustmentsForClosedReports(normalized), ...normalized.transactions]
      }
      saveData(normalized)
    }

    return normalized
  } catch (error) {
    // Si ocurre un error al cargar o parsear los datos (ej. JSON corrupto),
    // se registra el error y se devuelven los datos por defecto para evitar que la aplicación falle.
    // Antes se aparta lo que había: el siguiente guardado lo sustituye, y quizá se pueda recuperar.
    console.error("Error loading data:", error)
    if (stored) keepUnreadableData(stored)
    return defaultData
  }
}

/** Aparta unos datos ilegibles. Si ya hay otros apartados y sin recoger, se quedan los primeros. */
function keepUnreadableData(content: string): void {
  try {
    if (!localStorage.getItem(UNREADABLE_KEY)) localStorage.setItem(UNREADABLE_KEY, content)
  } catch (error) {
    console.error("Error keeping unreadable data:", error)
  }
}

/** Los datos ilegibles apartados, o `null` si no hay (ver `UnreadableDataNotice`). */
export function readUnreadableData(): string | null {
  try {
    return localStorage.getItem(UNREADABLE_KEY)
  } catch {
    return null
  }
}

/** Borra los datos ilegibles apartados (ya descargados). */
export function discardUnreadableData(): void {
  try {
    localStorage.removeItem(UNREADABLE_KEY)
  } catch {
    // Sin almacenamiento no había nada que borrar.
  }
}

/**
 * @function saveData
 * @description Guarda los datos de la aplicación en localStorage.
 *              Los datos se serializan a una cadena JSON antes de guardarse.
 * @param {AppData} data - El objeto `AppData` que se va a guardar.
 * @returns {boolean} Si se ha guardado (no se puede con el almacenamiento lleno o bloqueado).
 */
export function saveData(data: AppData): boolean {
  // Asegura que la función solo se ejecute en el lado del cliente.
  if (typeof window === "undefined") return false

  try {
    // Serializa el objeto `AppData` a una cadena JSON y lo guarda en localStorage.
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    return true
  } catch (error) {
    // Cuota llena o almacenamiento bloqueado (p. ej. modo privado): quien llama avisa al usuario.
    console.error("Error saving data:", error)
    return false
  }
}

/** Mensaje cuando no se puede guardar en este navegador (modo local). */
export const LOCAL_SAVE_ERROR =
  "No se han podido guardar los cambios en este navegador (el almacenamiento está lleno o bloqueado, p. ej. en modo privado). Exporta tus datos desde Configuración para no perderlos."

/**
 * @function serializeAppData
 * @description Convierte los datos de la aplicación en una cadena JSON formateada para exportarlos.
 *              Recibe los datos en memoria, así que sirve igual en modo local y en la nube.
 * @param {AppData} data - Los datos a exportar.
 * @returns {string} Una cadena JSON que representa los datos de la aplicación.
 */
export function serializeAppData(data: AppData): string {
  return JSON.stringify({ ...data, version: data.version ?? DATA_VERSION }, null, 2)
}

/**
 * @function downloadAppData
 * @description Descarga los datos como un archivo JSON en el navegador (copia de seguridad).
 * @param {AppData} data - Los datos a exportar.
 * @param {string} [label] - Se añade al nombre del archivo (p. ej. "antes-de-importar").
 * @returns {void}
 */
export function downloadAppData(data: AppData, label?: string): void {
  downloadText(serializeAppData(data), label)
}

/** Descarga un texto como archivo JSON, con la fecha de hoy en el nombre. */
export function downloadText(content: string, label?: string): void {
  // Crea un Blob (objeto de datos inmutables) con el contenido.
  const blob = new Blob([content], { type: "application/json" })
  // Crea una URL para el Blob.
  const url = URL.createObjectURL(blob)
  // Crea un elemento <a> temporal para simular un clic de descarga.
  const a = document.createElement("a")
  a.href = url
  // Define el nombre del archivo a descargar.
  a.download = `financial-data-${label ? `${label}-` : ""}${getTodayDate()}.json`
  document.body.appendChild(a) // Añade el elemento al DOM.
  a.click() // Simula un clic para iniciar la descarga.
  document.body.removeChild(a) // Elimina el elemento temporal.
  URL.revokeObjectURL(url) // Libera la URL del Blob para liberar memoria.
}

/** Resultado de leer un archivo importado. */
export type ImportResult = { ok: true; data: AppData } | { ok: false; error: string }

/**
 * @function parseImportedData
 * @description Lee un JSON exportado y lo convierte en un `AppData` listo para usar.
 *              Realiza una validación básica de la estructura, normaliza importes y aplica las
 *              migraciones de un solo uso que le falten (p. ej. la corrección de céntimos de v3).
 *              No guarda nada: quien llama decide dónde (localStorage o la nube).
 * @param {string} jsonString - La cadena JSON que contiene los datos a importar.
 * @returns {ImportResult} Los datos importados, o por qué el archivo no es válido.
 */
export function parseImportedData(jsonString: string): ImportResult {
  let raw: unknown
  try {
    raw = JSON.parse(jsonString)
  } catch {
    return { ok: false, error: "El archivo no es un JSON válido." }
  }
  // Un dato que la app no sabe leer rechaza el archivo entero (ver `validateImportedData`).
  const problem = validateImportedData(raw)
  if (problem) return { ok: false, error: problem }

  try {

    /**
     * Hidratación/Fallback: Construye el objeto `AppData` importado.
     * Si alguna propiedad esperada (ej. `transactions`, `reports`, `config`) no está presente
     * o no tiene el tipo correcto en el JSON importado, se usan arrays vacíos o la configuración por defecto.
     * Esto previene errores si el archivo importado está incompleto o mal formado.
     */
    const file = raw as { version?: unknown; transactions?: unknown; reports?: unknown; config?: unknown; goals?: unknown }
    const imported: AppData = dedupeAppData({
      version: DATA_VERSION,
      transactions: Array.isArray(file.transactions) ? (file.transactions as Transaction[]).map(normalizeTransaction) : [],
      // Los informes importados también se normalizan: pueden traer importes sin redondear.
      reports: Array.isArray(file.reports) ? (file.reports as MonthlyReport[]).map(normalizeReport) : [],
      config: {
        ...defaultConfig, // Empieza con la configuración por defecto
        ...(typeof file.config === "object" && file.config !== null ? file.config : {}), // Fusiona la configuración importada
      },
      // Un archivo anterior a la 3.3.0 no trae metas.
      goals: Array.isArray(file.goals) ? (file.goals as Goal[]).map(normalizeGoal) : [],
    })

    // Un archivo de una versión anterior a v3 recibe la corrección de céntimos de los meses cerrados.
    const fileVersion = typeof file.version === "number" ? file.version : 0
    if (fileVersion < 3) {
      imported.transactions = [...createRoundingAdjustmentsForClosedReports(imported), ...imported.transactions]
    }

    return { ok: true, data: imported }
  } catch (error) {
    console.error("Error importing data:", error)
    return { ok: false, error: "No se ha podido leer el archivo." }
  }
}

/**
 * @function hasAppData
 * @description Indica si unos datos tienen transacciones o informes (más allá de la configuración).
 * @param {AppData} data - Los datos a comprobar.
 * @returns {boolean} `true` si hay algo que conservar.
 */
export function hasAppData(data: AppData): boolean {
  return data.transactions.length > 0 || data.reports.length > 0 || (data.goals?.length ?? 0) > 0
}

/**
 * @constant {AppData} emptyAppData
 * @description Datos vacíos con la configuración por defecto (p. ej. un hogar recién creado sin subir nada).
 */
export const emptyAppData: AppData = { ...defaultData, version: DATA_VERSION }

/**
 * @function clearAllData
 * @description Elimina todos los datos de la aplicación de localStorage.
 *              Esta acción es irreversible.
 * @returns {void}
 */
export function clearAllData(): void {
  // Asegura que la función solo se ejecute en el lado del cliente.
  if (typeof window === "undefined") return
  // Elimina el elemento con la clave `STORAGE_KEY` de localStorage.
  localStorage.removeItem(STORAGE_KEY)
}

/**
 * @constant {string} LAST_SEEN_MONTH_KEY
 * @description Clave de localStorage con el último mes real ("YYYY-MM") en que se abrió la app.
 *              Sirve para detectar el cambio de mes de calendario y disparar la reconciliación de pagados.
 */
const LAST_SEEN_MONTH_KEY = "2budget:last-seen-month"

/**
 * @function getLastSeenMonth
 * @description Devuelve el último mes visto ("YYYY-MM") o `null` si no hay registro.
 * @returns {string | null}
 */
export function getLastSeenMonth(): string | null {
  if (typeof window === "undefined") return null
  try {
    return localStorage.getItem(LAST_SEEN_MONTH_KEY)
  } catch (error) {
    console.error("Error reading last seen month:", error)
    return null
  }
}

/**
 * @function setLastSeenMonth
 * @description Guarda el último mes visto ("YYYY-MM").
 * @param {string} monthKey - Clave de mes en formato "YYYY-MM".
 * @returns {void}
 */
export function setLastSeenMonth(monthKey: string): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(LAST_SEEN_MONTH_KEY, monthKey)
  } catch (error) {
    console.error("Error saving last seen month:", error)
  }
}

/**
 * @function hasAccountPromptBeenShown
 * @description Indica si ya se abrió sola la ventana de Cuenta para este usuario y etapa
 *              ("household" = crear o unirse a un hogar).
 *              Así solo se abre una vez, no en cada recarga.
 * @param {string} uid - Usuario de Firebase.
 * @param {"household"} stage - Etapa pendiente.
 * @returns {boolean}
 */
export function hasAccountPromptBeenShown(uid: string, stage: "household"): boolean {
  if (typeof window === "undefined") return true
  try {
    return localStorage.getItem(`2budget:account-prompt:${uid}:${stage}`) === "1"
  } catch {
    return false
  }
}

/**
 * @function markAccountPromptShown
 * @description Recuerda que ya se abrió sola la ventana de Cuenta para este usuario y etapa.
 * @param {string} uid - Usuario de Firebase.
 * @param {"household"} stage - Etapa pendiente.
 * @returns {void}
 */
export function markAccountPromptShown(uid: string, stage: "household"): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(`2budget:account-prompt:${uid}:${stage}`, "1")
  } catch (error) {
    console.error("Error saving account prompt flag:", error)
  }
}

/**
 * @function hasSeenTourOnDevice
 * @description Indica si este dispositivo ya completó el tour de bienvenida (como usuario `uid`,
 *              o sin cuenta si es `null`). Con cuenta, la fuente de verdad es el perfil; esto
 *              solo evita esperar a que llegue.
 * @param {string | null} uid - Usuario de Firebase, o `null` en modo solo local.
 * @returns {boolean}
 */
export function hasSeenTourOnDevice(uid: string | null): boolean {
  if (typeof window === "undefined") return true
  try {
    return localStorage.getItem(`2budget:tour-done:${uid ?? "local"}`) === "1"
  } catch {
    return false
  }
}

/**
 * @function markTourSeenOnDevice
 * @description Recuerda en este dispositivo que el tour ya se completó.
 * @param {string | null} uid - Usuario de Firebase, o `null` en modo solo local.
 * @returns {void}
 */
export function markTourSeenOnDevice(uid: string | null): void {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(`2budget:tour-done:${uid ?? "local"}`, "1")
  } catch (error) {
    console.error("Error saving tour flag:", error)
  }
}
