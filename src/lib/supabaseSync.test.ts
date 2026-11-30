import { describe, expect, it, vi } from 'vitest'
import {
  deleteAllQueueTokensFromCloud,
  deleteSingleQueueTokenFromCloud,
  flushActiveQueueTokensInCloud,
  deleteActiveQueueTokensFromCloud,
  mapAppointmentToDbPayload,
  mapDbRowToAppointment,
  mapDbRowToQueueToken,
  mapQueueTokenToDbPayload,
  mergeAppointments,
  mergeQueueTokens,
} from './supabaseSync'
import type { AppointmentRequest, QueueToken } from '../types'

describe('supabaseSync', () => {
  const sampleToken: QueueToken = {
    id: 't-1',
    token: 'A-001',
    patientId: 'p-1',
    patientName: 'Priya Mehta',
    email: 'priya@gmail.com',
    complaint: 'Severe headache and nausea',
    service: 'General Medicine',
    issuedAt: '2026-11-26T12:00:00.000Z',
    status: 'Waiting',
    isCheckedIn: false,
    isEmergencyPriority: true,
    emergencyReason: 'Acute trauma',
  }

  it('maps QueueToken to database payload correctly', () => {
    const payload = mapQueueTokenToDbPayload(sampleToken)
    expect(payload.id).toBe('t-1')
    expect(payload.patient_name).toBe('Priya Mehta')
    expect(payload.is_emergency_priority).toBe(true)
    expect(payload.emergency_reason).toBe('Acute trauma')
  })

  it('maps database row back to QueueToken', () => {
    const row = {
      id: 't-2',
      token: 'A-002',
      patient_id: 'p-2',
      patient_name: 'Rahul Sharma',
      email: 'rahul@gmail.com',
      service: 'Cardiology',
      issued_at: '2026-11-26T12:00:00.000Z',
      status: 'Waiting',
      is_checked_in: false,
      is_emergency_priority: false,
    }

    const token = mapDbRowToQueueToken(row)
    expect(token.id).toBe('t-2')
    expect(token.patientName).toBe('Rahul Sharma')
    expect(token.service).toBe('Cardiology')
    expect(token.isEmergencyPriority).toBe(false)
  })

  it('merges remote queue tokens into local cache', () => {
    const local = [sampleToken]
    const remote: QueueToken[] = [
      { ...sampleToken, status: 'Checked In', isCheckedIn: true },
      {
        id: 't-3',
        token: 'A-003',
        patientId: 'p-3',
        patientName: 'Aarav Patel',
        email: 'aarav@gmail.com',
        complaint: 'Routine checkup',
        service: 'General Medicine',
        issuedAt: '2026-11-26T12:05:00.000Z',
        status: 'Waiting',
        isCheckedIn: false,
      },
    ]

    const merged = mergeQueueTokens(remote, local)
    expect(merged).toHaveLength(2)
    const t1 = merged.find((t) => t.id === 't-1')
    expect(t1?.status).toBe('Checked In')
    expect(t1?.isCheckedIn).toBe(true)
  })

  it('maps AppointmentRequest to db payload and merges', () => {
    const app: AppointmentRequest = {
      id: 'a-1',
      patientId: 'p-1',
      patientName: 'Priya Mehta',
      email: 'priya@gmail.com',
      service: 'General Medicine',
      doctor: 'Dr. Kavita Rao',
      date: '2026-11-27',
      time: '10:00',
      reason: 'Checkup',
      status: 'Requested',
      consultationMode: 'In-person',
      consentSigned: true,
      reminderChannel: 'SMS',
      createdAt: '2026-11-26T12:00:00.000Z',
    }

    const payload = mapAppointmentToDbPayload(app)
    expect(payload.patient_name).toBe('Priya Mehta')
    expect(payload.doctor).toBe('Dr. Kavita Rao')

    const row = {
      id: 'a-1',
      patient_id: 'p-1',
      patient_name: 'Priya Mehta',
      email: 'priya@gmail.com',
      service: 'General Medicine',
      doctor: 'Dr. Kavita Rao',
      date: '2026-11-27',
      time: '10:00',
      reason: 'Checkup',
      status: 'Approved',
      consultation_mode: 'In-person',
      consent_signed: true,
      reminder_channel: 'SMS',
      created_at: '2026-11-26T12:00:00.000Z',
    }

    const mapped = mapDbRowToAppointment(row)
    expect(mapped.status).toBe('Approved')

    const merged = mergeAppointments([mapped], [app])
    expect(merged[0].status).toBe('Approved')
  })

  it('preserves locally expired status when merging against stale remote waiting token', () => {
    const localExpiredToken: QueueToken = {
      ...sampleToken,
      status: 'Expired',
      isExpired: true,
      expiredAt: '2026-11-27T10:00:00.000Z',
    }
    const staleRemoteToken: QueueToken = {
      ...sampleToken,
      status: 'Waiting',
      isExpired: false,
    }

    const merged = mergeQueueTokens([staleRemoteToken], [localExpiredToken])
    expect(merged[0].status).toBe('Expired')
    expect(merged[0].isExpired).toBe(true)
  })

  it('calls Supabase delete when deleteAllQueueTokensFromCloud is invoked', async () => {
    const mockNeq = vi.fn().mockResolvedValue({ error: null })
    const mockDelete = vi.fn().mockReturnValue({ neq: mockNeq })
    const mockFrom = vi.fn().mockReturnValue({ delete: mockDelete })
    const mockClient = { from: mockFrom }

    const res = await deleteAllQueueTokensFromCloud(mockClient)
    expect(res).toBe(true)
    expect(mockFrom).toHaveBeenCalledWith('queue_tokens')
    expect(mockDelete).toHaveBeenCalled()
  })

  it('calls Supabase update when flushActiveQueueTokensInCloud is invoked', async () => {
    const mockNeq = vi.fn().mockResolvedValue({ error: null })
    const mockUpdate = vi.fn().mockReturnValue({ neq: mockNeq })
    const mockFrom = vi.fn().mockReturnValue({ update: mockUpdate })
    const mockClient = { from: mockFrom }

    const res = await flushActiveQueueTokensInCloud(mockClient, '2026-11-27T10:00:00.000Z')
    expect(res).toBe(true)
    expect(mockFrom).toHaveBeenCalledWith('queue_tokens')
    expect(mockUpdate).toHaveBeenCalledWith({
      status: 'Expired',
      is_expired: true,
      expired_at: '2026-11-27T10:00:00.000Z',
    })
  })

  it('calls Supabase delete when deleteSingleQueueTokenFromCloud is invoked', async () => {
    const mockEq = vi.fn().mockResolvedValue({ error: null })
    const mockDelete = vi.fn().mockReturnValue({ eq: mockEq })
    const mockFrom = vi.fn().mockReturnValue({ delete: mockDelete })
    const mockClient = { from: mockFrom }

    const res = await deleteSingleQueueTokenFromCloud(mockClient, 't-99')
    expect(res).toBe(true)
    expect(mockFrom).toHaveBeenCalledWith('queue_tokens')
    expect(mockDelete).toHaveBeenCalled()
    expect(mockEq).toHaveBeenCalledWith('id', 't-99')
  })

  it('calls Supabase delete with active status filter when deleteActiveQueueTokensFromCloud is invoked', async () => {
    const mockOr = vi.fn().mockResolvedValue({ error: null })
    const mockDelete = vi.fn().mockReturnValue({ or: mockOr })
    const mockFrom = vi.fn().mockReturnValue({ delete: mockDelete })
    const mockClient = { from: mockFrom }

    const res = await deleteActiveQueueTokensFromCloud(mockClient)
    expect(res).toBe(true)
    expect(mockFrom).toHaveBeenCalledWith('queue_tokens')
    expect(mockDelete).toHaveBeenCalled()
    expect(mockOr).toHaveBeenCalledWith('status.eq.Waiting,status.eq.In progress')
  })
})
