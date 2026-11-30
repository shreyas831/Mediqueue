import { describe, expect, it } from 'vitest'
import type { QueueToken } from '../types'
import {
  buildQueueCsv,
  calculateQueueInsights,
  getQueuePosition,
  predictPatientTurnTime,
  generateDoctorFastSnapshot,
  evaluateSymptomEmergencyStatus,
  formatCountdownClock,
  sortQueueTokensByTriagePriority,
  isEmergencyToken,
  getEmergencyAheadCount,
} from './queueInsights'

const sampleTokens: QueueToken[] = [
  {
    id: 't-1',
    token: 'A-001',
    patientId: 'p-1',
    patientName: 'Ayesha',
    email: 'a@demo.com',
    age: '28',
    service: 'General Medicine',
    complaint: 'Fever',
    issuedAt: '2026-10-06T07:30:00.000Z',
    status: 'Waiting',
    isCheckedIn: false,
  },
  {
    id: 't-2',
    token: 'A-002',
    patientId: 'p-2',
    patientName: 'Sameer',
    email: 's@demo.com',
    age: '35',
    service: 'Dental',
    complaint: 'Tooth pain',
    issuedAt: '2026-10-06T07:55:00.000Z',
    status: 'Checked In',
    isCheckedIn: true,
    checkedInAt: '2026-10-06T08:10:00.000Z',
    checkInData: {
      checkedInAt: '2026-10-06T08:10:00.000Z',
      vitals: {
        bloodPressure: '140/90',
        heartRate: '90 bpm',
        temperature: '38.2 °C',
        oxygenLevel: '96 %',
      },
      triageLevel: 'Urgent',
      triageScore: 75,
      aiRiskSummary: 'Needs prompt review',
      assignedDoctor: 'Dr. Rao',
      roomNumber: 'Room 2',
      chiefComplaint: 'Tooth pain',
    },
  },
  {
    id: 't-3',
    token: 'A-003',
    patientId: 'p-3',
    patientName: 'Naina',
    email: 'n@demo.com',
    age: '44',
    service: 'General Medicine',
    complaint: 'High BP',
    issuedAt: '2026-10-06T08:00:00.000Z',
    status: 'In progress',
    isCheckedIn: true,
    checkedInAt: '2026-10-06T08:15:00.000Z',
    checkInData: {
      checkedInAt: '2026-10-06T08:15:00.000Z',
      vitals: {
        bloodPressure: '160/95',
        heartRate: '102 bpm',
        temperature: '37.4 °C',
        oxygenLevel: '94 %',
      },
      triageLevel: 'Emergency',
      triageScore: 92,
      aiRiskSummary: 'Needs emergency review',
      assignedDoctor: 'Dr. Rao',
      roomNumber: 'Room 1',
      chiefComplaint: 'High BP',
    },
  },
]

describe('calculateQueueInsights', () => {
  it('summarizes current queue status and measured wait durations accurately', () => {
    const referenceTime = new Date('2026-10-06T09:00:00.000Z').getTime()
    const result = calculateQueueInsights(sampleTokens, referenceTime)

    expect(result.totalPatients).toBe(3)
    expect(result.waitingNow).toBe(1)
    expect(result.checkedIn).toBe(2)
    expect(result.emergencyFlags).toBe(2)
    expect(result.nextToken).toBe('A-001')
    expect(result.busiestService).toBe('General Medicine')
    expect(result.avgWaitMinutes).toBe(40)
  })

  it('excludes completed patients from current check-in and next-patient counts', () => {
    const tokens: QueueToken[] = [
      { ...sampleTokens[0], status: 'Completed', isCheckedIn: true },
      { ...sampleTokens[1], status: 'Waiting', isCheckedIn: false },
    ]

    const result = calculateQueueInsights(tokens, new Date('2026-10-06T09:00:00.000Z').getTime())

    expect(result.waitingNow).toBe(1)
    expect(result.checkedIn).toBe(0)
    expect(result.nextToken).toBe('A-002')
  })
})

describe('getQueuePosition', () => {
  it('keeps checked-in patients in FIFO order until they are completed', () => {
    const serviceQueue = sampleTokens.map((token) => ({ ...token, service: 'General Medicine' }))

    expect(getQueuePosition(serviceQueue[2], serviceQueue)).toBe(3)
    expect(getQueuePosition(serviceQueue[2], [
      { ...serviceQueue[0], status: 'Completed' as const },
      serviceQueue[1],
      serviceQueue[2],
    ])).toBe(2)
  })

  it('returns null for completed, cancelled, or expired tokens', () => {
    expect(getQueuePosition({ ...sampleTokens[0], status: 'Completed' }, sampleTokens)).toBeNull()
    expect(getQueuePosition({ ...sampleTokens[0], status: 'Cancelled' }, sampleTokens)).toBeNull()
    expect(getQueuePosition({ ...sampleTokens[0], status: 'Expired' }, sampleTokens)).toBeNull()
  })
})

describe('buildQueueCsv', () => {
  it('exports a CSV file with the main queue fields', () => {
    const csv = buildQueueCsv(sampleTokens)

    expect(csv).toContain('token,patientName,service,status,triageLevel')
    expect(csv).toContain('A-001')
    expect(csv).toContain('General Medicine')
  })

  it('escapes quotes, commas, and line breaks in patient-provided fields', () => {
    const token = {
      ...sampleTokens[0],
      patientName: 'Mehta, Priya',
      complaint: 'Fever, "mild"\nheadache',
    }

    const csv = buildQueueCsv([token])

    expect(csv).toContain('"Mehta, Priya"')
    expect(csv).toContain('"Fever, ""mild""\nheadache"')
  })
})

describe('predictPatientTurnTime', () => {
  it('returns null for completed, cancelled, or expired tokens', () => {
    expect(predictPatientTurnTime({ ...sampleTokens[0], status: 'Completed' }, sampleTokens)).toBeNull()
    expect(predictPatientTurnTime({ ...sampleTokens[0], status: 'Cancelled' }, sampleTokens)).toBeNull()
    expect(predictPatientTurnTime({ ...sampleTokens[0], isExpired: true }, sampleTokens)).toBeNull()
  })

  it('calculates position, remaining minutes, turn time, and departure time based on travel buffer', () => {
    const refTime = new Date('2026-10-06T08:00:00.000Z').getTime()
    const tokens: QueueToken[] = [
      {
        id: 't-1',
        token: 'A-001',
        patientId: 'p-1',
        patientName: 'First Patient',
        email: 'p1@test.com',
        service: 'General Medicine',
        complaint: 'Fever',
        issuedAt: '2026-10-06T07:45:00.000Z',
        status: 'Waiting',
        isCheckedIn: false,
      },
      {
        id: 't-2',
        token: 'A-002',
        patientId: 'p-2',
        patientName: 'Second Patient',
        email: 'p2@test.com',
        service: 'General Medicine',
        complaint: 'Cough',
        issuedAt: '2026-10-06T07:50:00.000Z',
        status: 'Waiting',
        isCheckedIn: false,
      },
      {
        id: 't-3',
        token: 'A-003',
        patientId: 'p-3',
        patientName: 'Target Patient',
        email: 'p3@test.com',
        service: 'General Medicine',
        complaint: 'Headache',
        issuedAt: '2026-10-06T07:55:00.000Z',
        status: 'Waiting',
        isCheckedIn: false,
      },
    ]

    const prediction = predictPatientTurnTime(tokens[2], tokens, 20, refTime)
    expect(prediction).not.toBeNull()
    if (!prediction) return

    expect(prediction.token).toBe('A-003')
    expect(prediction.positionInQueue).toBe(3)
    expect(prediction.patientsAhead).toBe(2)
    expect(prediction.travelBufferMinutes).toBe(20)
    expect(prediction.predictedWaitMinutes).toBeGreaterThan(0)
    expect(prediction.predictedTurnTime).toBeTruthy()
    expect(prediction.recommendedArrivalTime).toBeTruthy()
    expect(prediction.recommendedDepartureTime).toBeTruthy()
    expect(prediction.readinessChecklist.length).toBeGreaterThan(0)
  })

  it('marks patient as at_clinic_ready when next in line (#1)', () => {
    const refTime = new Date('2026-10-06T08:00:00.000Z').getTime()
    const tokens: QueueToken[] = [
      {
        id: 't-only',
        token: 'A-001',
        patientId: 'p-1',
        patientName: 'Only Patient',
        email: 'p1@test.com',
        service: 'Dental Care',
        complaint: 'Tooth cleaning',
        issuedAt: '2026-10-06T07:58:00.000Z',
        status: 'Waiting',
        isCheckedIn: false,
      },
    ]

    const prediction = predictPatientTurnTime(tokens[0], tokens, 20, refTime)
    expect(prediction?.arrivalStatus).toBe('at_clinic_ready')
    expect(prediction?.statusBadge.label).toContain('Waiting Lounge Now')
  })
})

describe('generateDoctorFastSnapshot', () => {
  it('generates 1-sentence clinical brief and parses vitals anomalies', () => {
    const urgentToken: QueueToken = {
      id: 'tok-1',
      token: 'C-010',
      patientId: 'p-10',
      patientName: 'Ramesh',
      email: 'r@test.com',
      age: '56',
      service: 'Cardiology',
      complaint: 'Severe chest tightness',
      issuedAt: '2026-10-06T08:00:00.000Z',
      status: 'Checked In',
      isCheckedIn: true,
      checkInData: {
        checkedInAt: '2026-10-06T08:10:00.000Z',
        vitals: {
          bloodPressure: '165/100',
          heartRate: '112 bpm',
          temperature: '37.1 °C',
          oxygenLevel: '93 %',
          bloodSugar: '140 mg/dL',
        },
        triageLevel: 'Emergency',
        triageScore: 92,
        aiRiskSummary: 'Critical cardiology intake',
        assignedDoctor: 'Dr. Shah',
        roomNumber: 'Room 3',
        chiefComplaint: 'Severe chest tightness',
      },
    }

    const snapshot = generateDoctorFastSnapshot(urgentToken)

    expect(snapshot.patientName).toBe('Ramesh')
    expect(snapshot.tokenCode).toBe('C-010')
    expect(snapshot.riskBand).toBe('emergency')
    expect(snapshot.oneSentenceBrief).toContain('56yo presents with Severe chest tightness')
    expect(snapshot.oneSentenceBrief).toContain('triage acuity Emergency')
    expect(snapshot.vitals.bp.status).toBe('high')
    expect(snapshot.vitals.hr.status).toBe('tachycardia')
    expect(snapshot.vitals.spo2.status).toBe('hypoxia')
    expect(snapshot.redFlags.length).toBeGreaterThan(0)
    expect(snapshot.recommendedInvestigations).toContain('12-lead Electrocardiogram (ECG)')
  })
})

describe('evaluateSymptomEmergencyStatus (Red vs Green / Amber)', () => {
  it('classifies critical symptoms (e.g. chest pain, difficulty breathing) as RED emergency', () => {
    const analysis = evaluateSymptomEmergencyStatus('Severe crushing chest pain and difficulty breathing')
    expect(analysis.status).toBe('EMERGENCY_RED')
    expect(analysis.color).toBe('red')
    expect(analysis.badgeLabel).toContain('🔴 EMERGENCY')
    expect(analysis.directive).toContain('DO NOT wait at home')
  })

  it('classifies urgent symptoms as AMBER', () => {
    const analysis = evaluateSymptomEmergencyStatus('High fever and severe chills for 2 days')
    expect(analysis.status).toBe('URGENT_AMBER')
    expect(analysis.color).toBe('amber')
    expect(analysis.badgeLabel).toContain('🟡 URGENT')
  })

  it('classifies routine non-critical symptoms as GREEN safe to wait', () => {
    const analysis = evaluateSymptomEmergencyStatus('Routine health checkup and prescription refill')
    expect(analysis.status).toBe('SAFE_GREEN')
    expect(analysis.color).toBe('green')
    expect(analysis.badgeLabel).toContain('🟢 NON-EMERGENCY')
    expect(analysis.directive).toContain('comfortably relax at home')
  })
})

describe('formatCountdownClock', () => {
  it('formats seconds into padded hours, minutes, and seconds', () => {
    // 1122 seconds = 18 minutes, 42 seconds
    const clock = formatCountdownClock(1122)
    expect(clock.hours).toBe('00')
    expect(clock.minutes).toBe('18')
    expect(clock.seconds).toBe('42')
    expect(clock.formatted).toBe('00:18:42')

    // 3725 seconds = 1 hour, 2 minutes, 5 seconds
    const clock2 = formatCountdownClock(3725)
    expect(clock2.hours).toBe('01')
    expect(clock2.minutes).toBe('02')
    expect(clock2.seconds).toBe('05')
    expect(clock2.formatted).toBe('01:02:05')
  })

  it('clamps negative seconds to zero', () => {
    const clock = formatCountdownClock(-50)
    expect(clock.formatted).toBe('00:00:00')
    expect(clock.totalSeconds).toBe(0)
  })
})

describe('predictPatientTurnTime with AI Symptom Red/Green Emergency Pacing', () => {
  it('fast-tracks RED emergency symptoms to immediate arrival and zero departure countdown', () => {
    const emergencyToken: QueueToken = {
      id: 'em-1',
      token: 'E-999',
      patientId: 'p-99',
      patientName: 'Kavita',
      email: 'k@test.com',
      service: 'General Medicine',
      complaint: 'Crushing chest pain radiating to left arm',
      issuedAt: '2026-10-06T07:55:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
    }

    const prediction = predictPatientTurnTime(emergencyToken, [emergencyToken], 20)
    expect(prediction?.isEmergency).toBe(true)
    expect(prediction?.emergencyAnalysis.color).toBe('red')
    expect(prediction?.departureCountdownSeconds).toBe(0)
    expect(prediction?.statusBadge.label).toContain('🔴 EMERGENCY ALERT')
  })

  it('allows GREEN non-emergency patients to wait comfortably with full ticking countdown', () => {
    const routineToken: QueueToken = {
      id: 'rt-1',
      token: 'R-101',
      patientId: 'p-101',
      patientName: 'Aarav',
      email: 'a@test.com',
      service: 'General Medicine',
      complaint: 'Routine eye checkup and vision test',
      issuedAt: new Date(Date.now() - 5000).toISOString(),
      status: 'Waiting',
      isCheckedIn: false,
    }

    const prediction = predictPatientTurnTime(routineToken, [routineToken], 20)
    expect(prediction?.isEmergency).toBe(false)
    expect(prediction?.emergencyAnalysis.color).toBe('green')
    expect(prediction?.statusBadge.label).toContain('Waiting Lounge Now')
  })
})

describe('Emergency symptom prioritization & queue management impact', () => {
  it('correctly classifies all high-acuity symptoms requested by user as EMERGENCY_RED', () => {
    const criticalSymptoms = [
      'heavy breating problem',
      'heavy breathing and gasping',
      'road accedent near highway',
      'motorcycle accident with severe injury',
      'faction in right arm',
      'compound fracture in leg',
      'heavy chest pain with sweating',
      'severe chest pain radiating to back',
      'blood from fourhead after slip and fall',
      'blood from head trauma',
      'critical medical emergency',
    ]

    for (const symptom of criticalSymptoms) {
      const result = evaluateSymptomEmergencyStatus(symptom)
      expect(result.status, `Failed for symptom: ${symptom}`).toBe('EMERGENCY_RED')
      expect(result.color).toBe('red')
    }
  })

  it('correctly classifies normal and mild chest pain as non-emergency SAFE_GREEN', () => {
    const routineChestSymptoms = [
      'normal chest pain',
      'mild chest pain',
      'slight chest pain',
      'minor chest pain',
      'routine chest pain',
      'dull chest pain',
      'low chest pain',
      'normal chest',
    ]

    for (const symptom of routineChestSymptoms) {
      const result = evaluateSymptomEmergencyStatus(symptom)
      expect(result.status, `Expected SAFE_GREEN for: ${symptom}`).toBe('SAFE_GREEN')
      expect(result.color).toBe('green')
    }
  })

  it('correctly classifies high, heavy, severe, and crushing chest pain as EMERGENCY_RED', () => {
    const emergencyChestSymptoms = [
      'high chest pain',
      'heavy chest pain',
      'severe chest pain',
      'crushing chest pain',
      'crushing pain',
      'extreme chest pain',
      'heart attack',
      'cardiac arrest',
      'angina',
    ]

    for (const symptom of emergencyChestSymptoms) {
      const result = evaluateSymptomEmergencyStatus(symptom)
      expect(result.status, `Expected EMERGENCY_RED for: ${symptom}`).toBe('EMERGENCY_RED')
      expect(result.color).toBe('red')
    }
  })

  it('classifies unqualified moderate chest pain as URGENT_AMBER (not emergency)', () => {
    const result = evaluateSymptomEmergencyStatus('chest pain')
    expect(result.status).toBe('URGENT_AMBER')
    expect(result.color).toBe('amber')
  })

  it('moves emergency token to Position #1 ahead of earlier waiting routine tokens', () => {
    const routineToken1: QueueToken = {
      id: 'r-1',
      token: 'A-001',
      patientId: 'p-1',
      patientName: 'Ramesh',
      email: 'ramesh@test.com',
      service: 'General Medicine',
      complaint: 'Seasonal cough',
      issuedAt: '2026-10-06T09:00:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
    }

    const routineToken2: QueueToken = {
      id: 'r-2',
      token: 'A-002',
      patientId: 'p-2',
      patientName: 'Priya',
      email: 'priya@test.com',
      service: 'General Medicine',
      complaint: 'Mild headache',
      issuedAt: '2026-10-06T09:10:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
    }

    // Emergency token arrives later at 09:15 with heavy chest pain
    const emergencyToken: QueueToken = {
      id: 'em-1',
      token: 'A-003',
      patientId: 'p-3',
      patientName: 'Sanjay',
      email: 'sanjay@test.com',
      service: 'General Medicine',
      complaint: 'heavy chest pain and difficulty breathing',
      issuedAt: '2026-10-06T09:15:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
      isEmergencyPriority: true,
    }

    const rawQueue = [routineToken1, routineToken2, emergencyToken]
    expect(isEmergencyToken(emergencyToken)).toBe(true)
    expect(isEmergencyToken(routineToken1)).toBe(false)
    const prioritizedQueue = sortQueueTokensByTriagePriority(rawQueue)

    // Emergency token is prioritized to the very front (Position #1)
    expect(prioritizedQueue[0].id).toBe('em-1')
    expect(prioritizedQueue[1].id).toBe('r-1')
    expect(prioritizedQueue[2].id).toBe('r-2')

    // Position check via getQueuePosition
    expect(getQueuePosition(emergencyToken, rawQueue)).toBe(1)
    expect(getQueuePosition(routineToken1, rawQueue)).toBe(2)
    expect(getQueuePosition(routineToken2, rawQueue)).toBe(3)
  })

  it('does not kick out an in-progress consultation when an emergency arrives', () => {
    const inProgressToken: QueueToken = {
      id: 'in-prog-1',
      token: 'A-001',
      patientId: 'p-1',
      patientName: 'Current Patient',
      email: 'curr@test.com',
      service: 'General Medicine',
      complaint: 'Follow-up consultation',
      issuedAt: '2026-10-06T09:00:00.000Z',
      status: 'In progress',
      isCheckedIn: true,
    }

    const emergencyToken: QueueToken = {
      id: 'em-1',
      token: 'A-002',
      patientId: 'p-2',
      patientName: 'Accident Victim',
      email: 'acc@test.com',
      service: 'General Medicine',
      complaint: 'blood from forehead after bike accedent',
      issuedAt: '2026-10-06T09:15:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
      isEmergencyPriority: true,
    }

    const queue = [inProgressToken, emergencyToken]

    // Active in-progress patient remains in room
    const currentInRoom = queue.find((t) => t.status === 'In progress')
    expect(currentInRoom?.id).toBe('in-prog-1')

    // Next patient to be called into the room is the emergency patient
    const nextToCall = sortQueueTokensByTriagePriority(
      queue.filter((t) => t.status === 'Waiting')
    )[0]
    expect(nextToCall.id).toBe('em-1')
  })

  it('transparently adds an emergency buffer to routine patients turn predictions', () => {
    const routineToken: QueueToken = {
      id: 'r-1',
      token: 'A-001',
      patientId: 'p-1',
      patientName: 'Neha',
      email: 'neha@test.com',
      service: 'General Medicine',
      complaint: 'Eye checkup',
      issuedAt: '2026-10-06T09:00:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
    }

    const emergencyToken: QueueToken = {
      id: 'em-1',
      token: 'A-002',
      patientId: 'p-2',
      patientName: 'Vikram',
      email: 'vikram@test.com',
      service: 'General Medicine',
      complaint: 'heavy breating problem and chest pain',
      issuedAt: '2026-10-06T09:05:00.000Z',
      status: 'Waiting',
      isCheckedIn: false,
      isEmergencyPriority: true,
    }

    const allTokens = [routineToken, emergencyToken]

    expect(getEmergencyAheadCount(routineToken, allTokens)).toBe(1)

    const prediction = predictPatientTurnTime(routineToken, allTokens, 20, new Date('2026-10-06T09:10:00.000Z').getTime())
    expect(prediction?.isQueueDelayedByEmergency).toBe(true)
    expect(prediction?.emergenciesAheadCount).toBe(1)
    expect(prediction?.emergencyTriageBufferMinutes).toBe(12)
    expect(prediction?.emergencyTriageNotice).toContain('Emergency Triage in Progress')
  })
})
