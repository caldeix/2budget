/**
 * @file lib/cloud/repository.ts
 * @description Acceso a Firestore: perfil de usuario, hogar compartido, invitaciones y
 *              sincronización de los datos de la app, cifrados de extremo a extremo.
 *
 *              Modelo (ver `firestore.rules`):
 *                users/{uid}                          → perfil: hogar al que pertenece y email
 *                households/{hid}                     → miembros y `enc` (configuración cifrada)
 *                households/{hid}/keys/{uid}          → clave del hogar envuelta con la contraseña maestra de ese miembro
 *                households/{hid}/recovery/{uid}      → clave del hogar envuelta con el código de recuperación de ese miembro
 *                households/{hid}/transactions/{id}   → `{ enc }`: una transacción cifrada por documento
 *                households/{hid}/reports/{id}        → `{ enc }`: un informe cifrado por documento; en los
 *                                                       meses cerrados, con sus transacciones dentro
 *                                                       (ver `lib/cloud/archive.ts`)
 *                invites/{id}                         → invitación de un solo uso (48 h), con la clave
 *                                                       envuelta con un secreto que solo va en el código
 *
 *              En Firestore no hay nada de los datos en claro: ni importes, ni nombres, ni fechas
 *              de las transacciones. Ver `lib/cloud/crypto.ts`.
 */

import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocsFromServer,
  increment,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type QuerySnapshot,
  type Unsubscribe,
  type WriteBatch,
} from "firebase/firestore"
import type { AppConfig, AppData, Goal, MonthlyReport, Transaction } from "@/types"
import { DATA_VERSION, defaultConfig, normalizeGoal, normalizeReport, normalizeTransaction } from "@/lib/storage"
import { diffAppData, isEmptyDiff, mergeConfigChanges, mergeFieldChanges, mergeGoalChanges, type AppDataDiff } from "@/lib/cloud/diff"
import { dedupeAppData } from "@/lib/dedupe"
import {
  archivedMonthsOf,
  fromStored,
  planArchiving,
  reportMonth,
  toStored,
  transactionMonth,
  type ArchivePlan,
  type StoredReport,
} from "@/lib/cloud/archive"
import {
  decryptJson,
  encryptJson,
  generateDek,
  INVITE_KDF_ITERATIONS,
  MASTER_KDF_ITERATIONS,
  normalizeCode,
  randomReadable,
  RECOVERY_CODE_LENGTH,
  RECOVERY_KDF_ITERATIONS,
  toNonExtractable,
  unwrapDek,
  wrapDek,
  WrongPasswordError,
  type WrappedKey,
} from "@/lib/cloud/crypto"
import { saveCachedDek } from "@/lib/cloud/vault-cache"
import type { MasterCheckState } from "@/lib/cloud/master-check"
import type { UsageState } from "@/lib/cloud/usage"

/**
 * Rol de cada miembro en el hogar: quien lo crea es la Persona 1 y quien se une ocupa el que esté libre
 * (la Persona 2, salvo que la que se fue sea la 1).
 */
export type MemberRole = "person1" | "person2"

/**
 * @interface UserProfile
 * @description Perfil de un usuario en `users/{uid}`.
 */
export interface UserProfile extends MasterCheckState, UsageState {
  householdId: string | null
  email: string
  /** Email nuevo pendiente de confirmar por enlace (ver `requestEmailChange`). */
  pendingEmail?: string | null
  createdAt: string
  /** Cuándo completó el tour de bienvenida (si no existe, se le muestra al entrar). */
  tourCompletedAt?: string | null
}

/**
 * @interface HouseholdInfo
 * @description Datos del hogar que no forman parte de `AppData`.
 */
export interface HouseholdInfo {
  members: string[]
  roles: Record<string, MemberRole>
  memberEmails: Record<string, string>
  /** Versión más antigua de la app que entiende los datos del hogar (ver `lib/app-version.ts`). */
  minAppVersion?: string
  /** Documentos que no se han podido leer (dañados): se saltan y se avisa. */
  unreadable?: number
}

/** Duración de un código de invitación. */
const INVITE_TTL_MS = 48 * 60 * 60 * 1000

/** Partes del código de invitación: id del documento + secreto que nunca se guarda. */
const INVITE_ID_LENGTH = 8
const INVITE_SECRET_LENGTH = 12

/**
 * Operaciones por lote. Firestore admite 500, pero las reglas comprueban en cada escritura que
 * el usuario es miembro del hogar (una lectura del hogar), y un lote solo admite 20 de esas
 * lecturas. Con 20 operaciones nunca se supera, aunque Firestore no las agrupe.
 */
const BATCH_LIMIT = 20

/**
 * Meses archivados en la nube de cada hogar, según el último snapshot de informes. Las escrituras
 * mantienen esa misma disposición (ver `writeChanges` y `lib/cloud/archive.ts`).
 */
const archivedMonthsByHousehold = new Map<string, Set<string>>()

/** Versión del esquema de cifrado, guardada en el hogar (permite cambiarlo en el futuro). */
const CRYPTO_VERSION = 1

const userRef = (db: Firestore, uid: string) => doc(db, "users", uid)
const householdRef = (db: Firestore, hid: string) => doc(db, "households", hid)
const transactionsCol = (db: Firestore, hid: string) => collection(db, "households", hid, "transactions")
const reportsCol = (db: Firestore, hid: string) => collection(db, "households", hid, "reports")
// Metas de ahorro (3.3.0): un documento cifrado por meta, como las transacciones.
const goalsCol = (db: Firestore, hid: string) => collection(db, "households", hid, "goals")
const keyRef = (db: Firestore, hid: string, uid: string) => doc(db, "households", hid, "keys", uid)
const recoveryRef = (db: Firestore, hid: string, uid: string) => doc(db, "households", hid, "recovery", uid)
const inviteRef = (db: Firestore, id: string) => doc(db, "invites", id)

/** "Datos asociados" de cada documento cifrado: lo liga a su tipo e id. */
const context = {
  household: (hid: string) => `household:${hid}`,
  transaction: (id: string) => `transaction:${id}`,
  report: (id: string) => `report:${id}`,
  goal: (id: string) => `goal:${id}`,
}

type BatchOp = (batch: WriteBatch) => void

/**
 * @function commitInChunks
 * @description Ejecuta operaciones en lotes de como mucho `BATCH_LIMIT`, uno detrás de otro,
 *              esperando la confirmación del servidor. Cada lote es atómico.
 */
async function commitInChunks(db: Firestore, ops: BatchOp[]): Promise<void> {
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db)
    ops.slice(i, i + BATCH_LIMIT).forEach((op) => op(batch))
    await batch.commit()
  }
}

/** Ordena como en local: lo más reciente primero. */
function byCreatedAtDesc<T extends { createdAt: string }>(a: T, b: T): number {
  return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0
}

/** Error con mensaje para mostrar tal cual al usuario. */
export class HouseholdError extends Error {
  name = "HouseholdError"
}

// ---------------------------------------------------------------------------
// Perfil de usuario
// ---------------------------------------------------------------------------

/**
 * @function subscribeUserProfile
 * @description Escucha el perfil del usuario. Devuelve `null` si aún no existe.
 */
export function subscribeUserProfile(
  db: Firestore,
  uid: string,
  onProfile: (profile: UserProfile | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    userRef(db, uid),
    (snap) => onProfile(snap.exists() ? (snap.data() as UserProfile) : null),
    onError,
  )
}

/**
 * @function ensureUserProfile
 * @description Crea el perfil si no existe y lo mantiene al día con el email de la sesión.
 *              Tras confirmar un cambio de email, el nuevo se copia al perfil y al hogar.
 */
export async function ensureUserProfile(db: Firestore, uid: string, email: string): Promise<void> {
  const snap = await getDoc(userRef(db, uid))
  if (!snap.exists()) {
    const profile: UserProfile = { householdId: null, email, pendingEmail: null, createdAt: new Date().toISOString() }
    await setDoc(userRef(db, uid), profile)
    return
  }

  const profile = snap.data() as UserProfile
  if (profile.email === email) return

  const ops: BatchOp[] = [
    (batch) =>
      batch.update(userRef(db, uid), {
        email,
        // El cambio pendiente ya se confirmó: el email de la sesión es el nuevo.
        pendingEmail: profile.pendingEmail === email ? null : (profile.pendingEmail ?? null),
      }),
  ]
  if (profile.householdId) {
    const hid = profile.householdId
    ops.push((batch) => batch.update(householdRef(db, hid), { [`memberEmails.${uid}`]: email }))
  }
  await commitInChunks(db, ops)
}

/**
 * @function setPendingEmail
 * @description Guarda (o borra) el email nuevo pendiente de confirmar.
 */
export async function setPendingEmail(db: Firestore, uid: string, pendingEmail: string | null): Promise<void> {
  await updateDoc(userRef(db, uid), { pendingEmail })
}

/**
 * @function recordVisit
 * @description Registra una visita (un día de uso): actualiza `lastSeenAt` y suma uno a
 *              `visitDays`. Si falla (p. ej. sin conexión), no afecta al uso de la app.
 */
export function recordVisit(db: Firestore, uid: string): void {
  setDoc(userRef(db, uid), { lastSeenAt: new Date().toISOString(), visitDays: increment(1) }, { merge: true }).catch(
    (error) => console.error("Error recording visit:", error),
  )
}

/**
 * @function recordTourCompleted
 * @description Registra que el usuario ha completado el tour de bienvenida: ya no se le vuelve a
 *              mostrar en ningún dispositivo. Si falla (p. ej. sin conexión), no afecta al uso.
 */
export function recordTourCompleted(db: Firestore, uid: string): void {
  setDoc(userRef(db, uid), { tourCompletedAt: new Date().toISOString() }, { merge: true }).catch((error) =>
    console.error("Error recording tour completion:", error),
  )
}

/** Campos del perfil que marcan una comprobación correcta de la contraseña maestra. */
function masterCheckFields(): MasterCheckState {
  return { lastMasterCheckAt: new Date().toISOString(), masterCheckSnoozedUntil: null }
}

/**
 * @function recordMasterCheck
 * @description Registra que se acaba de escribir bien la contraseña maestra (reinicia el mes).
 *              Si falla (p. ej. sin conexión), no interrumpe la operación que la pidió.
 */
export function recordMasterCheck(db: Firestore, uid: string): void {
  setDoc(userRef(db, uid), masterCheckFields(), { merge: true }).catch((error) =>
    console.error("Error recording master password check:", error),
  )
}

/**
 * @function snoozeMasterCheck
 * @description Pospone la comprobación mensual hasta la fecha indicada.
 */
export async function snoozeMasterCheck(db: Firestore, uid: string, until: Date): Promise<void> {
  await setDoc(userRef(db, uid), { masterCheckSnoozedUntil: until.toISOString() }, { merge: true })
}

// ---------------------------------------------------------------------------
// Clave del hogar (contraseña maestra)
// ---------------------------------------------------------------------------

/**
 * @function getOwnWrappedKey
 * @description Copia de la clave del hogar de este miembro, envuelta con su contraseña maestra.
 */
export async function getOwnWrappedKey(db: Firestore, hid: string, uid: string): Promise<WrappedKey> {
  const snap = await getDoc(keyRef(db, hid, uid))
  if (!snap.exists()) {
    throw new HouseholdError("No se encuentra tu clave de este hogar. Sal del hogar y vuelve a unirte con una invitación.")
  }
  return snap.data() as WrappedKey
}

/**
 * @function unlockHousehold
 * @description Desbloquea el hogar con la contraseña maestra: recupera la clave del hogar y
 *              guarda una copia no extraíble en este dispositivo.
 * @returns {Promise<CryptoKey>} La clave (no extraíble) para cifrar y descifrar.
 */
export async function unlockHousehold(db: Firestore, hid: string, uid: string, masterPassword: string): Promise<CryptoKey> {
  const dek = await unwrapDek(await getOwnWrappedKey(db, hid, uid), masterPassword, false)
  await saveCachedDek(uid, hid, dek)
  recordMasterCheck(db, uid)
  return dek
}

/**
 * @function verifyMasterPassword
 * @description Comprueba la contraseña maestra (comprobación mensual) sin cambiar nada más.
 *              Lanza `WrongPasswordError` si no es la correcta.
 */
export async function verifyMasterPassword(db: Firestore, hid: string, uid: string, masterPassword: string): Promise<void> {
  await unwrapDek(await getOwnWrappedKey(db, hid, uid), masterPassword, false)
  recordMasterCheck(db, uid)
}

/**
 * @function unlockExtractableDek
 * @description Recupera la clave del hogar en versión extraíble, para volver a envolverla
 *              (invitar, cambiar la contraseña maestra). Exige la contraseña maestra.
 */
export async function unlockExtractableDek(db: Firestore, hid: string, uid: string, masterPassword: string): Promise<CryptoKey> {
  const dek = await unwrapDek(await getOwnWrappedKey(db, hid, uid), masterPassword, true)
  recordMasterCheck(db, uid)
  return dek
}

/**
 * @function changeMasterPassword
 * @description Cambia la contraseña maestra: solo se vuelve a envolver la clave del hogar con
 *              la nueva. Los datos no se tocan.
 */
export async function changeMasterPassword(
  db: Firestore,
  hid: string,
  uid: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const dek = await unlockExtractableDek(db, hid, uid, currentPassword)
  await setDoc(keyRef(db, hid, uid), await wrapDek(dek, newPassword, MASTER_KDF_ITERATIONS))
}

// ---------------------------------------------------------------------------
// Código de recuperación
// ---------------------------------------------------------------------------

/**
 * @function createRecovery
 * @description Genera un código de recuperación nuevo y la copia de la clave del hogar envuelta
 *              con él. El código solo se muestra una vez al usuario: no se guarda en ningún sitio.
 */
async function createRecovery(dek: CryptoKey): Promise<{ code: string; wrapped: WrappedKey }> {
  const code = randomReadable(RECOVERY_CODE_LENGTH)
  return { code, wrapped: await wrapDek(dek, code, RECOVERY_KDF_ITERATIONS) }
}

/**
 * @function regenerateRecoveryCode
 * @description Genera un código de recuperación nuevo (el anterior deja de funcionar).
 *              Exige la contraseña maestra.
 * @returns {Promise<string>} El código nuevo, para mostrarlo una sola vez.
 */
export async function regenerateRecoveryCode(db: Firestore, hid: string, uid: string, masterPassword: string): Promise<string> {
  const dek = await unlockExtractableDek(db, hid, uid, masterPassword)
  const recovery = await createRecovery(dek)
  await setDoc(recoveryRef(db, hid, uid), recovery.wrapped)
  return recovery.code
}

/** Error al usar un código de recuperación que no corresponde. */
export class WrongRecoveryCodeError extends Error {
  name = "WrongRecoveryCodeError"
  constructor() {
    super("El código de recuperación no es correcto. Revisa que esté completo y bien escrito.")
  }
}

/**
 * @function recoverWithCode
 * @description Elige una contraseña maestra nueva con el código de recuperación. El código usado
 *              queda gastado: se genera otro y se devuelve para mostrarlo.
 * @returns La clave (no extraíble) para este dispositivo y el código de recuperación nuevo.
 */
export async function recoverWithCode(
  db: Firestore,
  hid: string,
  uid: string,
  rawCode: string,
  newMasterPassword: string,
): Promise<{ dek: CryptoKey; recoveryCode: string }> {
  const snap = await getDoc(recoveryRef(db, hid, uid))
  if (!snap.exists()) {
    throw new HouseholdError("No tienes ningún código de recuperación generado para este hogar.")
  }

  let dek: CryptoKey
  try {
    dek = await unwrapDek(snap.data() as WrappedKey, normalizeCode(rawCode), true)
  } catch (error) {
    if (error instanceof WrongPasswordError) throw new WrongRecoveryCodeError()
    throw error
  }

  const recovery = await createRecovery(dek)
  const batch = writeBatch(db)
  batch.set(keyRef(db, hid, uid), await wrapDek(dek, newMasterPassword, MASTER_KDF_ITERATIONS))
  batch.set(recoveryRef(db, hid, uid), recovery.wrapped)
  batch.set(userRef(db, uid), masterCheckFields(), { merge: true })
  await batch.commit()

  const localDek = await toNonExtractable(dek)
  await saveCachedDek(uid, hid, localDek)
  return { dek: localDek, recoveryCode: recovery.code }
}

// ---------------------------------------------------------------------------
// Datos del hogar
// ---------------------------------------------------------------------------

/**
 * @function createDecryptingCache
 * @description Descifra los documentos de un snapshot reutilizando los que no han cambiado
 *              (mismo `enc`): en cada cambio solo se descifra lo nuevo.
 *
 *              Cada documento se descifra por separado (3.1.0): uno dañado ya no impide abrir el
 *              hogar, se salta y se cuenta en `unreadable`. Si no se puede leer NINGUNO, la clave no
 *              es la buena y se lanza el error, como antes. Saltarlos es seguro: la sincronización y
 *              el archivado solo tocan los documentos que han leído.
 */
function createDecryptingCache<T>(dek: CryptoKey, contextFor: (id: string) => string) {
  let cache = new Map<string, { enc: string; value: T }>()
  return async (snap: QuerySnapshot): Promise<{ values: T[]; unreadable: number }> => {
    const next = new Map<string, { enc: string; value: T }>()
    let unreadable = 0
    let firstError: unknown = null
    for (const d of snap.docs) {
      const raw = d.data()
      const cached = cache.get(d.id)
      if (cached && cached.enc === raw.enc) {
        next.set(d.id, cached)
        continue
      }
      try {
        next.set(d.id, { enc: raw.enc, value: await decryptJson<T>(dek, raw.enc, contextFor(d.id)) })
      } catch (error) {
        unreadable += 1
        firstError ??= error
        console.error(`Unreadable document ${d.id}:`, error)
      }
    }
    if (unreadable > 0 && next.size === 0) throw firstError
    cache = next
    return { values: [...next.values()].map((entry) => entry.value), unreadable }
  }
}

/**
 * @function readHouseholdDoc
 * @description Descifra la configuración del hogar y extrae sus miembros.
 */
async function readHouseholdDoc(
  dek: CryptoKey,
  hid: string,
  snap: DocumentSnapshot,
): Promise<{ config: AppConfig; version: number; rev: string; info: HouseholdInfo }> {
  const raw = snap.data() ?? {}
  const payload = await decryptJson<{ config: AppConfig; version: number }>(dek, raw.enc, context.household(hid))
  return {
    config: { ...defaultConfig, ...(payload.config ?? {}) },
    version: typeof payload.version === "number" ? payload.version : DATA_VERSION,
    // Revisión de la configuración (3.1.1, ver `writeHouseholdConfig`); "" en hogares anteriores.
    rev: typeof raw.rev === "string" ? raw.rev : "",
    info: {
      members: raw.members ?? [],
      roles: raw.roles ?? {},
      memberEmails: raw.memberEmails ?? {},
      ...(typeof raw.minAppVersion === "string" && { minAppVersion: raw.minAppVersion }),
    },
  }
}

/**
 * @function ensureMinAppVersion
 * @description Sube la versión mínima del hogar a la que necesitan sus datos, si estaba por debajo
 *              (ver `lib/app-version.ts`). Un campo en claro del hogar: así una app más antigua sabe
 *              que no puede seguir sin descifrar nada.
 */
export async function ensureMinAppVersion(db: Firestore, hid: string, required: string): Promise<void> {
  await updateDoc(householdRef(db, hid), { minAppVersion: required })
}

/**
 * @function subscribeHousehold
 * @description Escucha el hogar (documento + transacciones + informes), lo descifra y entrega
 *              un `AppData` completo cuando han llegado los tres. Con la caché local de
 *              Firestore, los cambios propios llegan al instante, aunque no haya conexión.
 * @param onLost - Se llama si el hogar deja de existir o ya no se tiene acceso.
 * @returns {Unsubscribe} Función para dejar de escuchar.
 */
export function subscribeHousehold(
  db: Firestore,
  hid: string,
  dek: CryptoKey,
  onData: (data: AppData, info: HouseholdInfo) => void,
  onLost: () => void,
  onError: (error: Error) => void,
): Unsubscribe {
  let household: { config: AppConfig; version: number; rev: string; info: HouseholdInfo } | null = null
  // Tal cual están en la nube: transacciones sueltas e informes (los cerrados, con su archivo).
  let live: Transaction[] | null = null
  let storedReports: StoredReport[] | null = null
  let goals: Goal[] | null = null
  // Si lo último recibido viene del servidor (no de la caché): solo entonces se archiva.
  let liveFromServer = false
  let reportsFromServer = false
  let hasArchived = false
  let hasReplayedConfig = false
  let active = true
  // Descifrar es asíncrono: una cola mantiene el orden de los snapshots.
  let queue = Promise.resolve()

  const emit = () => {
    if (!active || !household || !live || !storedReports || !goals) return
    // Un informe por mes y una transacción por id (ver `lib/dedupe.ts`).
    const merged = dedupeAppData(fromStored(live, storedReports))
    const transactions = merged.transactions.map(normalizeTransaction).sort(byCreatedAtDesc)
    const reports = merged.reports.map(normalizeReport).sort(byCreatedAtDesc)
    onData(
      { transactions, reports, config: household.config, version: household.version, goals: goals.map(normalizeGoal) },
      { ...household.info, ...(unreadable.transactions + unreadable.reports + unreadable.goals > 0 && { unreadable: unreadable.transactions + unreadable.reports + unreadable.goals }) },
    )

    // Una vez por apertura, con datos del servidor: archiva los meses cerrados pendientes.
    if (!hasArchived && liveFromServer && reportsFromServer) {
      hasArchived = true
      const plan = planArchiving(live, storedReports, new Date())
      if (plan.reportsToWrite.length > 0 || plan.transactionIdsToDelete.length > 0) {
        commitArchivePlan(db, hid, dek, plan).catch((error) => console.error("Error archiving closed months:", error))
      }
    }
  }

  const handleError = (error: Error & { code?: string }) => {
    if (!active) return
    if (error.code === "permission-denied") onLost()
    else if (error.name === "OperationError") {
      onError(new HouseholdError("No se pueden descifrar los datos del hogar con tu clave."))
    } else onError(error)
  }

  const enqueue = (work: () => Promise<void>) => {
    queue = queue.then(work).catch(handleError)
  }

  // Documentos que no se han podido descifrar (dañados), por colección.
  const unreadable = { transactions: 0, reports: 0, goals: 0 }
  const decryptTransactions = createDecryptingCache<Transaction>(dek, context.transaction)
  const decryptReports = createDecryptingCache<StoredReport>(dek, context.report)
  const decryptGoals = createDecryptingCache<Goal>(dek, context.goal)

  const unsubscribers = [
    onSnapshot(
      householdRef(db, hid),
      (snap) => {
        if (!snap.exists()) {
          onLost()
          return
        }
        enqueue(async () => {
          household = await readHouseholdDoc(dek, hid, snap)
          householdRevByHid.set(hid, household.rev)
          emit()
          // Con lo del servidor, una vez por apertura: un cambio de configuración que quedó a medias.
          if (!snap.metadata.fromCache && !hasReplayedConfig) {
            hasReplayedConfig = true
            replayPendingConfig(db, hid, dek, household.rev).catch((error) =>
              console.error("Error replaying a pending settings change:", error),
            )
          }
        })
      },
      handleError,
    ),
    onSnapshot(
      transactionsCol(db, hid),
      (snap) =>
        enqueue(async () => {
          const result = await decryptTransactions(snap)
          live = result.values
          unreadable.transactions = result.unreadable
          liveFromServer = !snap.metadata.fromCache
          emit()
        }),
      handleError,
    ),
    onSnapshot(
      reportsCol(db, hid),
      (snap) =>
        enqueue(async () => {
          rememberRevs(hid, "reports", snap)
          const result = await decryptReports(snap)
          storedReports = result.values
          unreadable.reports = result.unreadable
          reportsFromServer = !snap.metadata.fromCache
          archivedMonthsByHousehold.set(hid, archivedMonthsOf(storedReports))
          emit()
        }),
      handleError,
    ),
    onSnapshot(
      goalsCol(db, hid),
      (snap) =>
        enqueue(async () => {
          rememberRevs(hid, "goals", snap)
          const result = await decryptGoals(snap)
          goals = result.values
          unreadable.goals = result.unreadable
          emit()
        }),
      (error: Error & { code?: string }) => {
        // Con las reglas anteriores a la 3.3.0 no se pueden leer las metas: sin metas, pero el hogar
        // sigue funcionando (no es que se haya perdido el acceso).
        if (error.code === "permission-denied") {
          console.error("Goals are not readable (are the 3.3.0 Firestore rules published?):", error)
          enqueue(async () => {
            goals = []
            emit()
          })
        } else handleError(error)
      },
    ),
  ]

  return () => {
    active = false
    unsubscribers.forEach((unsubscribe) => unsubscribe())
  }
}

/**
 * Revisión de la configuración de cada hogar que tiene este dispositivo (la del último snapshot, o
 * la de su última escritura, que aún puede no haber llegado en un snapshot).
 */
const householdRevByHid = new Map<string, string>()

/** Revisión nueva de la configuración: cualquier valor distinto del anterior. */
const newRev = () => crypto.randomUUID()

/** Código de un error de Firestore (`permission-denied`, `not-found`...). */
const errorCode = (error: unknown) => (error as { code?: string } | null)?.code

/**
 * @function writeHouseholdConfig
 * @description Escribe la configuración del hogar (3.1.1). La configuración es un único documento
 *              cifrado y antes ganaba el último en escribir: si la pareja cambiaba otra cosa a la
 *              vez (o sin conexión), se perdía. Ahora cada escritura dice de qué revisión parte
 *              (`prevRev`) y las reglas la rechazan si en el servidor ya hay otra. Entonces se
 *              vuelve a leer y se aplican, en una transacción, solo los campos que cambió este
 *              dispositivo (ver `mergeConfigChanges`).
 */
async function writeHouseholdConfig(
  db: Firestore,
  hid: string,
  dek: CryptoKey,
  prev: AppData,
  next: AppData,
): Promise<{ acknowledged: Promise<void> }> {
  const version = next.version ?? DATA_VERSION
  const enc = await encryptJson(dek, { config: next.config, version }, context.household(hid))
  const rev = newRev()
  const prevRev = householdRevByHid.get(hid) ?? ""
  householdRevByHid.set(hid, rev)
  // Se apunta en el dispositivo hasta que el servidor lo confirme (3.21.0, ver `replayPendingConfig`).
  await savePendingConfig(dek, hid, prev.config, next.config, rev)
  const batch = writeBatch(db)
  batch.update(householdRef(db, hid), { enc, rev, prevRev })
  const acknowledged = batch
    .commit()
    .catch(async (error) => {
      if (errorCode(error) !== "permission-denied") throw error
      // Otra revisión en el servidor: se vuelve a aplicar este cambio sobre ella.
      await mergeConfigOnServer(db, hid, dek, prev.config, next.config, version)
    })
    .then(() => clearPendingConfig(hid, rev))
  return { acknowledged }
}

/** Aplica, en una transacción, los cambios de configuración de `prev` a `next` sobre lo del servidor. */
async function mergeConfigOnServer(
  db: Firestore,
  hid: string,
  dek: CryptoKey,
  prev: AppConfig,
  next: AppConfig,
  version: number,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(householdRef(db, hid))
    if (!snap.exists()) throw new HouseholdError("El hogar ya no existe.")
    const server = await readHouseholdDoc(dek, hid, snap)
    const config = mergeConfigChanges(server.config, prev, next)
    const mergedEnc = await encryptJson(dek, { config, version }, context.household(hid))
    const mergedRev = newRev()
    householdRevByHid.set(hid, mergedRev)
    tx.update(householdRef(db, hid), { enc: mergedEnc, rev: mergedRev, prevRev: server.rev })
  })
}

// Cambio de configuración pendiente (3.21.0). La mezcla con lo de la pareja (ver arriba) vivía solo en
// memoria: si la app se cerraba antes de que el servidor respondiera, al reabrir Firestore reintentaba la
// escritura, el servidor la rechazaba por la revisión y nadie la volvía a aplicar. Ahora el cambio se
// guarda en el dispositivo, cifrado con la clave del hogar, y se vuelve a mezclar al abrir.

const pendingConfigKey = (hid: string) => `2budget:pending-config:${hid}`
const pendingConfigContext = (hid: string) => `pending-config:${hid}`
/** Revisión del último cambio apuntado en esta sesión, por hogar. */
const lastPendingConfigRev = new Map<string, string>()
interface PendingConfig {
  prev: AppConfig
  next: AppConfig
  rev: string
}

/** Guarda el cambio; si ya había otro sin confirmar, se juntan (desde el primero hasta el último). */
async function savePendingConfig(dek: CryptoKey, hid: string, prev: AppConfig, next: AppConfig, rev: string) {
  try {
    const earlier = await readPendingConfig(dek, hid)
    const entry: PendingConfig = { prev: earlier?.prev ?? prev, next, rev }
    lastPendingConfigRev.set(hid, rev)
    localStorage.setItem(pendingConfigKey(hid), await encryptJson(dek, entry, pendingConfigContext(hid)))
  } catch (error) {
    console.error("Error saving a pending settings change:", error)
  }
}

async function readPendingConfig(dek: CryptoKey, hid: string): Promise<PendingConfig | null> {
  const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(pendingConfigKey(hid))
  if (!stored) return null
  try {
    return await decryptJson<PendingConfig>(dek, stored, pendingConfigContext(hid))
  } catch {
    localStorage.removeItem(pendingConfigKey(hid))
    return null
  }
}

/** El servidor ha confirmado el cambio `rev`: si es el último apuntado, ya no queda nada pendiente. */
async function clearPendingConfig(hid: string, rev: string) {
  try {
    if (lastPendingConfigRev.get(hid) === rev) localStorage.removeItem(pendingConfigKey(hid))
  } catch {
    // Sin almacenamiento en el dispositivo: no había nada apuntado.
  }
}

/**
 * @function replayPendingConfig
 * @description Al abrir, con la configuración del servidor: si quedó un cambio sin confirmar y el servidor
 *              no lo tiene (otra revisión), se vuelve a mezclar. Mezclar dos veces lo mismo no cambia nada.
 */
async function replayPendingConfig(db: Firestore, hid: string, dek: CryptoKey, serverRev: string): Promise<void> {
  const pending = await readPendingConfig(dek, hid)
  if (!pending) return
  if (serverRev !== pending.rev) await mergeConfigOnServer(db, hid, dek, pending.prev, pending.next, DATA_VERSION)
  localStorage.removeItem(pendingConfigKey(hid))
}

// ---------------------------------------------------------------------------
// Revisiones de informes y metas (3.21.0)
// ---------------------------------------------------------------------------

/**
 * Última revisión conocida de cada informe y meta (`hogar/colección/id`). Como la de la configuración: cada
 * escritura dice de cuál parte (`prevRev`) y las reglas la rechazan si en el servidor ya hay otra. Antes
 * ganaba el último en guardar y, si las dos personas tocaban la misma meta a la vez, se perdía dinero.
 */
const docRevs = new Map<string, string>()
const revKey = (ref: DocumentReference) => ref.path

/** Apunta las revisiones de los documentos de un snapshot (las del servidor o las propias pendientes). */
function rememberRevs(hid: string, col: "reports" | "goals", snap: QuerySnapshot): void {
  for (const d of snap.docs) {
    const rev = d.data().rev
    if (typeof rev === "string") docRevs.set(`households/${hid}/${col}/${d.id}`, rev)
  }
}

/**
 * Si las reglas publicadas aún no conocen las revisiones (la app sale antes que las reglas): entonces se
 * escribe como antes, solo `enc`, y gana el último.
 */
let rulesWithoutRev = false

/**
 * @function writeWithRev
 * @description Escribe un informe o una meta cifrados con su revisión. Si las reglas lo rechazan porque
 *              en el servidor hay otra revisión, en una transacción se lee lo del servidor y se escribe
 *              `merge(servidor)` (que puede lanzar un error para no escribir). Si lo rechazan porque no
 *              conocen las revisiones, se escribe sin ellas.
 *              `enc` llega ya cifrado y la escritura se lanza sin esperas: así dos cambios seguidos del
 *              mismo documento salen en orden.
 */
function writeWithRev<T>(
  db: Firestore,
  dek: CryptoKey,
  ref: DocumentReference,
  ctx: string,
  enc: string,
  merge: (server: T) => T,
): Promise<void> {
  const key = revKey(ref)
  if (rulesWithoutRev) return setDoc(ref, { enc })
  const prevRev = docRevs.get(key) ?? ""
  const rev = newRev()
  docRevs.set(key, rev)
  return setDoc(ref, { enc, rev, prevRev }).catch(async (error) => {
    if (errorCode(error) !== "permission-denied") throw error
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref)
      const serverRev = snap.exists() ? snap.data().rev : undefined
      if (typeof serverRev !== "string" || serverRev === prevRev) {
        // No es un choque de revisiones: las reglas publicadas aún no las admiten.
        rulesWithoutRev = true
        docRevs.delete(key)
        tx.set(ref, { enc })
        return
      }
      const server = await decryptJson<T>(dek, snap.data()!.enc, ctx)
      const merged = merge(server)
      const mergedRev = newRev()
      docRevs.set(key, mergedRev)
      tx.set(ref, { enc: await encryptJson(dek, merged, ctx), rev: mergedRev, prevRev: serverRev })
    })
  })
}

/**
 * @function diffToOps
 * @description Convierte una diferencia en operaciones de escritura cifradas sobre el hogar (la
 *              configuración va aparte, ver `writeHouseholdConfig`, y los informes y las metas también,
 *              ver `writeWithRev`). Las ediciones de transacciones que ya existían van en `updates`,
 *              cada una en su propio lote (ver `writeChanges`).
 */
async function diffToOps(
  db: Firestore,
  hid: string,
  dek: CryptoKey,
  diff: AppDataDiff,
): Promise<{
  ops: BatchOp[]
  updates: { op: BatchOp; transaction: Transaction; enc: string }[]
}> {
  const ops: BatchOp[] = []
  const updates: { op: BatchOp; transaction: Transaction; enc: string }[] = []
  for (const t of diff.transactionsToSet) {
    const enc = await encryptJson(dek, t, context.transaction(t.id))
    ops.push((batch) => batch.set(doc(transactionsCol(db, hid), t.id), { enc }))
  }
  for (const t of diff.transactionsToUpdate) {
    const enc = await encryptJson(dek, t, context.transaction(t.id))
    updates.push({ op: (batch) => batch.update(doc(transactionsCol(db, hid), t.id), { enc }), transaction: t, enc })
  }
  for (const id of diff.transactionIdsToDelete) ops.push((batch) => batch.delete(doc(transactionsCol(db, hid), id)))
  for (const id of diff.reportIdsToDelete) ops.push((batch) => batch.delete(doc(reportsCol(db, hid), id)))
  for (const id of diff.goalIdsToDelete) ops.push((batch) => batch.delete(doc(goalsCol(db, hid), id)))
  return { ops, updates }
}

/**
 * @function writeChanges
 * @description Cifra y escribe en la nube la diferencia entre dos estados.
 *              La promesa se resuelve en cuanto el cambio está en la caché local de Firestore
 *              (al momento, también sin conexión); `acknowledged` se resuelve cuando lo confirma
 *              el servidor. Separarlo permite encadenar cambios sin esperar a la red.
 *              `changed` indica si había algo que escribir (si no, no llegará ningún snapshot nuevo).
 */
export async function writeChanges(
  db: Firestore,
  hid: string,
  dek: CryptoKey,
  prev: AppData,
  next: AppData,
): Promise<{ acknowledged: Promise<void>; changed: boolean }> {
  // Se compara con la disposición de la nube: lo de los meses archivados va dentro de su informe.
  const archived = archivedMonthsByHousehold.get(hid) ?? new Set<string>()
  const storedPrev = toStored(prev, archived)
  const storedNext = toStored(next, archived)
  const diff = diffAppData(storedPrev, storedNext)
  if (isEmptyDiff(diff)) return { acknowledged: Promise.resolve(), changed: false }

  const { ops, updates } = await diffToOps(db, hid, dek, diff)
  const commits: Promise<void>[] = []
  if (diff.householdChanged) commits.push((await writeHouseholdConfig(db, hid, dek, prev, next)).acknowledged)
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db)
    ops.slice(i, i + BATCH_LIMIT).forEach((op) => op(batch))
    commits.push(batch.commit())
  }
  // Informes y metas, cada uno con su revisión (3.21.0): si la pareja lo cambió a la vez, se mezcla.
  const prevReports = new Map(storedPrev.reports.map((r) => [r.id, r]))
  for (const r of diff.reportsToSet) {
    const before = prevReports.get(r.id)
    const enc = await encryptJson(dek, r, context.report(r.id))
    commits.push(
      writeWithRev(db, dek, doc(reportsCol(db, hid), r.id), context.report(r.id), enc, (server: StoredReport) =>
        before ? mergeFieldChanges(server, before, r) : r,
      ),
    )
  }
  const prevGoals = new Map((storedPrev.goals ?? []).map((g) => [g.id, g]))
  for (const g of diff.goalsToSet) {
    const before = prevGoals.get(g.id)
    const enc = await encryptJson(dek, g, context.goal(g.id))
    commits.push(
      writeWithRev(db, dek, doc(goalsCol(db, hid), g.id), context.goal(g.id), enc, (server: Goal) =>
        before ? mergeGoalChanges(server, before, g) : g,
      ),
    )
  }
  // Cada edición en su lote: si la pareja borró esa transacción, solo falla esa (y no reaparece).
  for (const { op, transaction, enc } of updates) {
    const batch = writeBatch(db)
    op(batch)
    commits.push(batch.commit().catch(async (error) => {
      if (errorCode(error) !== "not-found") throw error
      // 3.21.0: si no está porque su mes se archivó entre tanto (otro dispositivo, o esta edición se hizo
      // sin conexión), la edición vuelve como documento suelto: al leer gana al archivo y la siguiente
      // apertura la mete dentro (ver `lib/cloud/archive.ts`). Antes se perdía sin aviso.
      if (await isInArchive(db, hid, dek, transaction)) {
        await setDoc(doc(transactionsCol(db, hid), transaction.id), { enc })
      }
    }))
  }
  return { acknowledged: Promise.all(commits).then(() => undefined), changed: true }
}

/**
 * @function isInArchive
 * @description Si la transacción está dentro del archivo de su mes en el servidor (y no borrada).
 *              Solo se mira cuando una edición no encuentra su documento, que es raro: lee los informes.
 */
async function isInArchive(db: Firestore, hid: string, dek: CryptoKey, t: Transaction): Promise<boolean> {
  const snap = await getDocs(reportsCol(db, hid))
  for (const d of snap.docs) {
    const raw = d.data() as { enc?: string }
    if (typeof raw.enc !== "string") continue
    try {
      const report = await decryptJson<StoredReport>(dek, raw.enc, context.report(d.id))
      if (reportMonth(report) === transactionMonth(t)) return Boolean(report.archive?.some((a) => a.id === t.id))
    } catch {
      // Un informe ilegible no decide nada: se mira el siguiente.
    }
  }
  return false
}

/**
 * @function commitArchivePlan
 * @description Archiva meses cerrados: primero reescribe sus informes con las transacciones
 *              dentro y, después, borra los documentos sueltos. En ese orden nunca se pierde nada:
 *              si se corta a medias, el archivo ya manda y la próxima apertura termina de borrar.
 */
async function commitArchivePlan(db: Firestore, hid: string, dek: CryptoKey, plan: ArchivePlan): Promise<void> {
  // Con revisión (3.21.0): si la pareja cambió el informe entre tanto, falla y no se borra nada; la
  // próxima apertura lo vuelve a intentar con lo nuevo.
  const encrypted = await Promise.all(plan.reportsToWrite.map((r) => encryptJson(dek, r, context.report(r.id))))
  await Promise.all(
    plan.reportsToWrite.map((r, i) =>
      writeWithRev<StoredReport>(db, dek, doc(reportsCol(db, hid), r.id), context.report(r.id), encrypted[i], () => {
        throw new Error(`Report ${r.id} changed while archiving`)
      }),
    ),
  )
  await commitInChunks(
    db,
    plan.transactionIdsToDelete.map((id) => (batch: WriteBatch) => batch.delete(doc(transactionsCol(db, hid), id))),
  )
}

// ---------------------------------------------------------------------------
// Hogar e invitaciones
// ---------------------------------------------------------------------------

/**
 * @function createHousehold
 * @description Crea un hogar con el usuario como único miembro (Persona 1): genera la clave del
 *              hogar, la envuelve con su contraseña maestra y sube los datos iniciales cifrados
 *              (vacíos o los que había en este dispositivo).
 * @param onCreated - Recibe el código de recuperación en cuanto el hogar existe, antes de subir los datos
 *        (3.21.0): si la subida falla, el código ya se ha enseñado. Antes solo llegaba al terminar bien.
 * @returns El id del hogar y el código de recuperación (para mostrarlo una sola vez).
 */
export async function createHousehold(
  db: Firestore,
  uid: string,
  email: string,
  initial: AppData,
  masterPassword: string,
  onCreated?: (recoveryCode: string) => void,
): Promise<{ householdId: string; recoveryCode: string }> {
  const hid = doc(collection(db, "households")).id
  const dek = await generateDek()
  const ownKey = await wrapDek(dek, masterPassword, MASTER_KDF_ITERATIONS)
  const recovery = await createRecovery(dek)
  const enc = await encryptJson(dek, { config: initial.config, version: initial.version ?? DATA_VERSION }, context.household(hid))

  // La clave queda guardada en el dispositivo ANTES de apuntar el perfil al hogar: así, al
  // cambiar de hogar, la app la encuentra y no pide la contraseña que se acaba de escribir.
  await saveCachedDek(uid, hid, await toNonExtractable(dek))

  // 1. Hogar, clave del miembro y perfil, juntos: nunca queda un hogar a medias.
  const batch = writeBatch(db)
  batch.set(householdRef(db, hid), {
    members: [uid],
    roles: { [uid]: "person1" },
    memberEmails: { [uid]: email },
    enc,
    cryptoVersion: CRYPTO_VERSION,
    createdBy: uid,
    createdAt: new Date().toISOString(),
  })
  batch.set(keyRef(db, hid, uid), ownKey)
  batch.set(recoveryRef(db, hid, uid), recovery.wrapped)
  batch.set(userRef(db, uid), { householdId: hid, ...masterCheckFields() }, { merge: true })
  await batch.commit()
  onCreated?.(recovery.code)

  // 2. Los datos, cifrados y en lotes (pueden ser cientos de transacciones).
  const empty: AppData = { transactions: [], reports: [], config: initial.config, version: initial.version }
  const { acknowledged } = await writeChanges(db, hid, dek, empty, initial)
  await acknowledged
  return { householdId: hid, recoveryCode: recovery.code }
}

/**
 * @function createInvite
 * @description Genera un código de invitación de un solo uso, válido 48 horas. Si se pasa el
 *              código anterior (el que se estaba enseñando), se borra en la misma escritura: así
 *              "Generar otro código" deja solo uno válido.
 *              El código tiene dos partes: el id del documento y un secreto con el que se
 *              envuelve la clave del hogar. El secreto NO se guarda en Firestore: solo lo tiene
 *              quien recibe el código, así que nadie más puede usar la invitación para leer los datos.
 * @param {CryptoKey} extractableDek - Clave del hogar extraíble (ver `unlockExtractableDek`).
 * @returns El código completo (20 caracteres) y su caducidad.
 */
export async function createInvite(
  db: Firestore,
  hid: string,
  uid: string,
  extractableDek: CryptoKey,
  previousCode?: string,
): Promise<{ code: string; expiresAt: Date }> {
  const id = randomReadable(INVITE_ID_LENGTH)
  const secret = randomReadable(INVITE_SECRET_LENGTH)
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS)
  const batch = writeBatch(db)
  batch.set(inviteRef(db, id), {
    householdId: hid,
    createdBy: uid,
    expiresAt: Timestamp.fromDate(expiresAt),
    ...(await wrapDek(extractableDek, secret, INVITE_KDF_ITERATIONS)),
  })
  if (previousCode) batch.delete(inviteRef(db, normalizeCode(previousCode).slice(0, INVITE_ID_LENGTH)))
  await batch.commit()
  return { code: id + secret, expiresAt }
}

/**
 * @function joinHousehold
 * @description Une al usuario a un hogar con un código de invitación (ocupa el puesto libre):
 *              recupera la clave del hogar con el secreto del código y la vuelve a envolver con
 *              su propia contraseña maestra. Las reglas solo permiten añadir el propio uid, a un
 *              hogar de un miembro y con una invitación vigente de ese hogar.
 * @returns El id del hogar y el código de recuperación (para mostrarlo una sola vez).
 */
export async function joinHousehold(
  db: Firestore,
  rawCode: string,
  uid: string,
  email: string,
  masterPassword: string,
): Promise<{ householdId: string; recoveryCode: string }> {
  const code = normalizeCode(rawCode)
  if (code.length !== INVITE_ID_LENGTH + INVITE_SECRET_LENGTH) {
    throw new HouseholdError("El código debe tener 20 caracteres. Revisa que esté completo.")
  }
  const id = code.slice(0, INVITE_ID_LENGTH)
  const secret = code.slice(INVITE_ID_LENGTH)

  const invite = await getDoc(inviteRef(db, id))
  if (!invite.exists()) throw new HouseholdError("El código no existe. Revisa que esté bien escrito.")

  const data = invite.data() as WrappedKey & { householdId: string; expiresAt: Timestamp }
  if (data.expiresAt.toMillis() < Date.now()) throw new HouseholdError("El código ha caducado. Pide uno nuevo.")

  let dek: CryptoKey
  try {
    dek = await unwrapDek(data, secret, true)
  } catch (error) {
    if (error instanceof WrongPasswordError) throw new HouseholdError("El código no es correcto. Revisa que esté bien escrito.")
    throw error
  }

  const householdId = data.householdId
  // Su clave, envuelta con su contraseña maestra, y su código de recuperación.
  const ownKey = await wrapDek(dek, masterPassword, MASTER_KDF_ITERATIONS)
  const recovery = await createRecovery(dek)
  // La clave queda guardada en el dispositivo antes de unirse (como al crear un hogar).
  await saveCachedDek(uid, householdId, await toNonExtractable(dek))

  // Todo en una sola escritura (3.0.3): unirse, su clave, su perfil y gastar la invitación. Las
  // reglas exigen que la invitación desaparezca en la misma escritura, así que no se puede reutilizar.
  const join = async (role: MemberRole) => {
    const batch = writeBatch(db)
    batch.update(householdRef(db, householdId), {
      members: arrayUnion(uid),
      [`roles.${uid}`]: role,
      [`memberEmails.${uid}`]: email,
      joinCode: id,
    })
    batch.set(keyRef(db, householdId, uid), ownKey)
    batch.set(recoveryRef(db, householdId, uid), recovery.wrapped)
    batch.set(userRef(db, uid), { householdId, ...masterCheckFields() }, { merge: true })
    batch.delete(inviteRef(db, id))
    await batch.commit()
  }
  const isDenied = (error: unknown) => (error as { code?: string }).code === "permission-denied"
  try {
    // Quien se une aún no puede leer el hogar, así que no sabe qué puesto está libre: las reglas solo
    // admiten ese (3.18.2). Si no es el de la Persona 2, es que la que se fue era la 1.
    await join("person2").catch((error) => {
      if (!isDenied(error)) throw error
      return join("person1")
    })
  } catch (error) {
    if (isDenied(error)) {
      throw new HouseholdError("No puedes unirte a este hogar: ya tiene dos miembros o el código no es válido.")
    }
    throw error
  }
  return { householdId, recoveryCode: recovery.code }
}

/**
 * @function leaveHousehold
 * @description Saca al usuario del hogar (y borra su clave y su código de recuperación). Si era
 *              el último miembro, borra el hogar y todos sus datos.
 */
export async function leaveHousehold(db: Firestore, hid: string, uid: string): Promise<void> {
  // Con el servidor (3.22.0): sin conexión, la caché podría decir que se es el único miembro y borrar
  // a medias. Sin red, `getDocFromServer` falla y no se toca nada.
  const snap = await getDocFromServer(householdRef(db, hid)).catch((error) => {
    if (errorCode(error) === "unavailable") throw new HouseholdError("Necesitas conexión para salir.")
    // Ya no es miembro (su pareja le quitó del hogar, 3.22.0): solo queda soltar el perfil.
    if (errorCode(error) === "permission-denied") return null
    throw error
  })
  if (snap === null) {
    await setDoc(userRef(db, uid), { householdId: null }, { merge: true })
    return
  }
  const members: string[] = snap.exists() ? (snap.data().members ?? []) : []

  if (members.length > 1) {
    // Queda el otro miembro: solo se sale este. Su clave, el hogar y su perfil en el mismo lote.
    const batch = writeBatch(db)
    batch.delete(keyRef(db, hid, uid))
    batch.delete(recoveryRef(db, hid, uid))
    batch.update(householdRef(db, hid), {
      members: arrayRemove(uid),
      [`roles.${uid}`]: deleteField(),
      [`memberEmails.${uid}`]: deleteField(),
    })
    batch.set(userRef(db, uid), { householdId: null }, { merge: true })
    await batch.commit()
    return
  }

  if (snap.exists()) {
    // Último miembro: primero los datos (las reglas comprueban que aún es miembro). La clave va en el
    // último lote, con el hogar (3.22.0): si algo falla antes, el hogar sigue abriéndose con la
    // contraseña de siempre y salir se puede repetir, que borra lo que quede.
    const [transactions, reports, goalDocs] = await Promise.all([
      getDocsFromServer(transactionsCol(db, hid)),
      getDocsFromServer(reportsCol(db, hid)),
      // Sin las reglas de la 3.3.0 no se pueden leer: no hay metas que borrar.
      getDocsFromServer(goalsCol(db, hid)).catch(() => null),
    ])
    await commitInChunks(
      db,
      [...transactions.docs, ...reports.docs, ...(goalDocs?.docs ?? [])].map((d) => (batch: WriteBatch) => batch.delete(d.ref)),
    )
  }
  const batch = writeBatch(db)
  if (snap.exists()) {
    batch.delete(keyRef(db, hid, uid))
    batch.delete(recoveryRef(db, hid, uid))
    batch.delete(householdRef(db, hid))
  }
  batch.set(userRef(db, uid), { householdId: null }, { merge: true })
  await batch.commit()
}

// ---------------------------------------------------------------------------
// Invitaciones sin usar y quitar a la pareja (3.22.0)
// ---------------------------------------------------------------------------

/** Invitación sin usar: su id (el principio del código; el secreto no se guarda) y su caducidad. */
export interface PendingInvite {
  id: string
  expiresAt: Date
}

/**
 * @function listInvites
 * @description Invitaciones del hogar que aún no se han usado ni han caducado. Antes no había forma de
 *              verlas: un código pasado por un canal equivocado seguía valiendo 48 horas.
 */
export async function listInvites(db: Firestore, hid: string): Promise<PendingInvite[]> {
  const snap = await getDocs(query(collection(db, "invites"), where("householdId", "==", hid)))
  const now = Date.now()
  return snap.docs
    .map((d) => ({ id: d.id, expiresAt: (d.data().expiresAt as Timestamp).toDate() }))
    .filter((invite) => invite.expiresAt.getTime() > now)
    .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
}

/** Anula una invitación: el código deja de servir. */
export async function cancelInvite(db: Firestore, id: string): Promise<void> {
  const batch = writeBatch(db)
  batch.delete(inviteRef(db, id))
  await batch.commit()
}

/**
 * @function removeMember
 * @description Quita del hogar al otro miembro: deja de ser miembro (las reglas le impiden leer nada desde
 *              ese momento) y se borran sus copias de la clave. Lo que tuviera exportado o en su
 *              dispositivo no se puede quitar. Para volver necesita una invitación nueva.
 */
export async function removeMember(db: Firestore, hid: string, uid: string, otherUid: string): Promise<void> {
  if (otherUid === uid) throw new HouseholdError("Para irte tú, usa «Salir del hogar».")
  const batch = writeBatch(db)
  batch.update(householdRef(db, hid), {
    members: arrayRemove(otherUid),
    [`roles.${otherUid}`]: deleteField(),
    [`memberEmails.${otherUid}`]: deleteField(),
  })
  batch.delete(keyRef(db, hid, otherUid))
  batch.delete(recoveryRef(db, hid, otherUid))
  await batch.commit()
}

/**
 * @function deleteUserProfile
 * @description Borra el perfil del usuario (paso previo a eliminar su cuenta).
 */
export async function deleteUserProfile(db: Firestore, uid: string): Promise<void> {
  const batch = writeBatch(db)
  batch.delete(userRef(db, uid))
  await batch.commit()
}
