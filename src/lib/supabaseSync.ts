import type { AppointmentRequest, PatientAccount, QueueToken } from '../types'

/**
 * Converts a database row from public.queue_tokens to a strongly-typed QueueToken
 */
export function mapDbRowToQueueToken(row: Record<string, any>): QueueToken {
  return {
    id: String(row.id),
    token: String(row.token),
    patientId: String(row.patient_id ?? ''),
    patientName: String(row.patient_name ?? ''),
    email: String(row.email ?? ''),
    phone: String(row.phone ?? ''),
    age: String(row.age ?? ''),
    photo: String(row.photo ?? ''),
    service: String(row.service ?? 'General Medicine'),
    complaint: String(row.complaint ?? ''),
    issuedAt: row.issued_at ? new Date(row.issued_at).toISOString() : new Date().toISOString(),
    status: (row.status as QueueToken['status']) || 'Waiting',
    isCheckedIn: Boolean(row.is_checked_in),
    isExpired: Boolean(row.is_expired),
    expiredAt: row.expired_at ? new Date(row.expired_at).toISOString() : undefined,
    checkedInAt: row.checked_in_at ? new Date(row.checked_in_at).toISOString() : undefined,
    checkedOutAt: row.checked_out_at ? new Date(row.checked_out_at).toISOString() : undefined,
    checkoutNotes: row.checkout_notes ? String(row.checkout_notes) : undefined,
    checkInData: row.check_in_data || undefined,
    prescriptions: Array.isArray(row.prescriptions) ? row.prescriptions : undefined,
    isEmergencyPriority: Boolean(row.is_emergency_priority),
    emergencyReason: row.emergency_reason ? String(row.emergency_reason) : undefined,
    emergencyFlaggedAt: row.emergency_flagged_at ? new Date(row.emergency_flagged_at).toISOString() : undefined,
  }
}

/**
 * Converts a QueueToken to a public.queue_tokens table payload
 */
export function mapQueueTokenToDbPayload(token: QueueToken): Record<string, any> {
  return {
    id: token.id,
    token: token.token,
    patient_id: token.patientId,
    patient_name: token.patientName,
    email: token.email.trim().toLowerCase(),
    phone: token.phone || '',
    age: token.age || '',
    photo: token.photo || '',
    service: token.service,
    complaint: token.complaint || '',
    issued_at: token.issuedAt,
    status: token.status,
    is_checked_in: Boolean(token.isCheckedIn),
    is_expired: Boolean(token.isExpired),
    expired_at: token.expiredAt || null,
    checked_in_at: token.checkedInAt || null,
    checked_out_at: token.checkedOutAt || null,
    checkout_notes: token.checkoutNotes || '',
    check_in_data: token.checkInData || null,
    prescriptions: token.prescriptions || [],
    is_emergency_priority: Boolean(token.isEmergencyPriority),
    emergency_reason: token.emergencyReason || '',
    emergency_flagged_at: token.emergencyFlaggedAt || null,
  }
}

/**
 * Converts a database row from public.appointment_requests to an AppointmentRequest
 */
export function mapDbRowToAppointment(row: Record<string, any>): AppointmentRequest {
  return {
    id: String(row.id),
    patientId: String(row.patient_id ?? ''),
    patientName: String(row.patient_name ?? ''),
    email: String(row.email ?? ''),
    phone: String(row.phone ?? ''),
    service: String(row.service ?? 'General Medicine'),
    doctor: String(row.doctor ?? ''),
    date: String(row.date ?? ''),
    time: String(row.time ?? ''),
    reason: String(row.reason ?? ''),
    status: (row.status as AppointmentRequest['status']) || 'Requested',
    consultationMode: (row.consultation_mode as AppointmentRequest['consultationMode']) || 'In-person',
    consentSigned: Boolean(row.consent_signed ?? true),
    reminderChannel: (row.reminder_channel as AppointmentRequest['reminderChannel']) || 'SMS',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  }
}

/**
 * Converts an AppointmentRequest to a public.appointment_requests table payload
 */
export function mapAppointmentToDbPayload(app: AppointmentRequest): Record<string, any> {
  return {
    id: app.id,
    patient_id: app.patientId,
    patient_name: app.patientName,
    email: app.email.trim().toLowerCase(),
    phone: app.phone || '',
    service: app.service,
    doctor: app.doctor,
    date: app.date,
    time: app.time,
    reason: app.reason || '',
    status: app.status,
    consultation_mode: app.consultationMode,
    consent_signed: Boolean(app.consentSigned),
    reminder_channel: app.reminderChannel || 'SMS',
    created_at: app.createdAt || new Date().toISOString(),
  }
}

/**
 * Saves or updates a QueueToken in Supabase
 */
export async function saveQueueTokenToCloud(supabaseClient: any, token: QueueToken): Promise<void> {
  if (!supabaseClient) return
  const payload = mapQueueTokenToDbPayload(token)
  const { error } = await supabaseClient.from('queue_tokens').upsert(payload, { onConflict: 'id' })
  if (error) {
    console.warn('Could not save queue token to Supabase:', error.message)
  }
}

/**
 * Fetches all QueueTokens from Supabase
 */
export async function fetchQueueTokensFromCloud(supabaseClient: any): Promise<QueueToken[]> {
  if (!supabaseClient) return []
  const { data, error } = await supabaseClient
    .from('queue_tokens')
    .select('*')
    .order('issued_at', { ascending: false })

  if (error) {
    console.warn('Could not fetch queue tokens from Supabase:', error.message)
    return []
  }

  return (data || []).map(mapDbRowToQueueToken)
}

/**
 * Permanently deletes all QueueTokens from Supabase cloud database
 */
export async function deleteAllQueueTokensFromCloud(supabaseClient: any): Promise<boolean> {
  if (!supabaseClient) return false
  try {
    const { error } = await supabaseClient
      .from('queue_tokens')
      .delete()
      .neq('id', '_all_clear_')
    if (error) {
      console.warn('Could not delete all queue tokens from Supabase:', error.message)
      return false
    }
    return true
  } catch (err) {
    console.warn('Exception deleting all queue tokens from Supabase:', err)
    return false
  }
}

/**
 * Permanently deletes a single QueueToken from Supabase cloud database by ID
 */
export async function deleteSingleQueueTokenFromCloud(supabaseClient: any, tokenId: string): Promise<boolean> {
  if (!supabaseClient || !tokenId) return false
  try {
    const { error } = await supabaseClient
      .from('queue_tokens')
      .delete()
      .eq('id', tokenId)
    if (error) {
      console.warn(`Could not delete queue token ${tokenId} from Supabase:`, error.message)
      return false
    }
    return true
  } catch (err) {
    console.warn(`Exception deleting queue token ${tokenId} from Supabase:`, err)
    return false
  }
}

/**
 * Flushes active queue tokens in Supabase by setting their status to Expired
 */
export async function flushActiveQueueTokensInCloud(supabaseClient: any, expiredAtIso: string): Promise<boolean> {
  if (!supabaseClient) return false
  try {
    const { error } = await supabaseClient
      .from('queue_tokens')
      .update({
        status: 'Expired',
        is_expired: true,
        expired_at: expiredAtIso,
      })
      .neq('status', 'Expired')
    if (error) {
      console.warn('Could not flush active queue tokens in Supabase:', error.message)
      return false
    }
    return true
  } catch (err) {
    console.warn('Exception flushing active queue tokens in Supabase:', err)
    return false
  }
}

/**
 * Purges and permanently deletes all active waiting/shift queue tokens from Supabase
 */
export async function deleteActiveQueueTokensFromCloud(supabaseClient: any): Promise<boolean> {
  if (!supabaseClient) return false
  try {
    const { error } = await supabaseClient
      .from('queue_tokens')
      .delete()
      .or('status.eq.Waiting,status.eq.In progress')
    if (error) {
      console.warn('Could not delete active queue tokens from Supabase:', error.message)
      return false
    }
    return true
  } catch (err) {
    console.warn('Exception deleting active queue tokens from Supabase:', err)
    return false
  }
}

/**
 * Saves or updates an AppointmentRequest in Supabase
 */
export async function saveAppointmentToCloud(supabaseClient: any, appointment: AppointmentRequest): Promise<void> {
  if (!supabaseClient) return
  const payload = mapAppointmentToDbPayload(appointment)
  const { error } = await supabaseClient.from('appointment_requests').upsert(payload, { onConflict: 'id' })
  if (error) {
    console.warn('Could not save appointment to Supabase:', error.message)
  }
}

/**
 * Fetches all AppointmentRequests from Supabase
 */
export async function fetchAppointmentsFromCloud(supabaseClient: any): Promise<AppointmentRequest[]> {
  if (!supabaseClient) return []
  const { data, error } = await supabaseClient
    .from('appointment_requests')
    .select('*')
    .order('created_at', { ascending: false })

  if (error) {
    console.warn('Could not fetch appointments from Supabase:', error.message)
    return []
  }

  return (data || []).map(mapDbRowToAppointment)
}

/**
 * Saves or updates a Patient Profile with vitals in Supabase
 */
export async function savePatientProfileToCloud(
  supabaseClient: any,
  patient: PatientAccount,
  vitals?: Record<string, string>
): Promise<void> {
  if (!supabaseClient) return
  const payload: Record<string, any> = {
    id: patient.id,
    name: patient.name,
    email: patient.email.trim().toLowerCase(),
    phone: patient.phone || '',
    age: patient.age || '',
    photo: patient.photo || '',
    password: patient.password || 'patient123',
    role: 'patient',
    service: 'General Medicine',
    updated_at: new Date().toISOString(),
  }

  if (vitals) {
    if (vitals.bloodPressure) payload.blood_pressure = vitals.bloodPressure
    if (vitals.temperature) payload.body_temperature = vitals.temperature
    if (vitals.weightKg) payload.weight_kg = vitals.weightKg
    if (vitals.heartRate) payload.heart_rate = vitals.heartRate
    if (vitals.oxygenLevel) payload.oxygen_level = vitals.oxygenLevel
    if (vitals.bloodSugar) payload.blood_sugar = vitals.bloodSugar
  }

  const { error } = await supabaseClient.from('profiles').upsert(payload, { onConflict: 'email' })
  if (error) {
    console.warn('Could not save patient profile to Supabase:', error.message)
  }
}

/**
 * Merges cloud tokens with local storage tokens safely without losing offline items
 */
export function mergeQueueTokens(remoteTokens: QueueToken[], localTokens: QueueToken[]): QueueToken[] {
  if (!remoteTokens.length) return localTokens
  const tokenMap = new Map<string, QueueToken>()

  // Local first
  for (const t of localTokens) {
    tokenMap.set(t.id, t)
  }

  // Remote merge
  for (const remote of remoteTokens) {
    const local = tokenMap.get(remote.id)
    if (!local) {
      tokenMap.set(remote.id, remote)
    } else {
      // If locally expired, keep local expired status over stale waiting
      const localExpired = local.isExpired || local.status === 'Expired'
      const remoteWaiting = remote.status === 'Waiting' && !remote.isExpired
      if (localExpired && remoteWaiting) {
        tokenMap.set(remote.id, {
          ...remote,
          status: 'Expired',
          isExpired: true,
          expiredAt: local.expiredAt || remote.expiredAt,
          isCheckedIn: false,
        })
      } else {
        tokenMap.set(remote.id, remote)
      }
    }
  }

  return Array.from(tokenMap.values())
}

/**
 * Merges cloud appointments with local storage appointments safely
 */
export function mergeAppointments(remoteApps: AppointmentRequest[], localApps: AppointmentRequest[]): AppointmentRequest[] {
  if (!remoteApps.length) return localApps
  const appMap = new Map<string, AppointmentRequest>()

  for (const a of localApps) {
    appMap.set(a.id, a)
  }

  for (const a of remoteApps) {
    appMap.set(a.id, a)
  }

  return Array.from(appMap.values())
}
