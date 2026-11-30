import type { PatientAccount, QueueToken } from '../types'

export type QueueInsightSummary = {
  totalPatients: number
  waitingNow: number
  checkedIn: number
  emergencyFlags: number
  avgWaitMinutes: number
  nextToken: string
  busiestService: string
  completionRate: number
  recommendedAction: string
}

export function getQueuePosition(token: QueueToken, tokens: QueueToken[]): number | null {
  if (
    token.isExpired ||
    token.status === 'Completed' ||
    token.status === 'Cancelled' ||
    token.status === 'Expired'
  ) return null

  const activeServiceQueue = sortQueueTokensByTriagePriority(
    tokens.filter((entry) =>
      entry.service === token.service &&
      !entry.isExpired &&
      entry.status !== 'Completed' &&
      entry.status !== 'Cancelled' &&
      entry.status !== 'Expired'
    )
  )

  const index = activeServiceQueue.findIndex((entry) => entry.id === token.id)
  return index < 0 ? null : index + 1
}

export function calculateQueueInsights(tokens: QueueToken[], referenceTime = Date.now()): QueueInsightSummary {
  const totalPatients = tokens.length
  const waitingNow = tokens.filter((token) => token.status === 'Waiting' && !token.isCheckedIn && !token.isExpired).length
  const checkedIn = tokens.filter((token) => token.status === 'Checked In' || token.status === 'In progress').length
  const emergencyFlags = tokens.filter((token) => {
    const triageLevel = token.checkInData?.triageLevel
    const triageScore = token.checkInData?.triageScore ?? 0
    return triageLevel === 'Emergency' || triageLevel === 'Urgent' || triageScore >= 70
  }).length

  const waitMinutes = tokens.flatMap((token) => {
    if (token.status === 'Cancelled' || token.status === 'Expired' || token.isExpired) return []

    const issuedAt = new Date(token.issuedAt).getTime()
    const checkedInAt = token.checkedInAt ?? token.checkInData?.checkedInAt
    const waitEndedAt = token.status === 'Waiting' && !token.isCheckedIn
      ? referenceTime
      : checkedInAt
        ? new Date(checkedInAt).getTime()
        : Number.NaN

    if (!Number.isFinite(issuedAt) || !Number.isFinite(waitEndedAt) || waitEndedAt < issuedAt) return []
    return [Math.round((waitEndedAt - issuedAt) / 60000)]
  })

  const avgWaitMinutes = waitMinutes.length > 0
    ? Math.round(waitMinutes.reduce((sum, minutes) => sum + minutes, 0) / waitMinutes.length)
    : 0

  const nextToken = sortQueueTokensByTriagePriority(tokens)
    .find((token) => token.status === 'Waiting' && !token.isCheckedIn && !token.isExpired)?.token ?? 'None'

  const serviceCounts = tokens.reduce<Record<string, number>>((result, token) => {
    const service = token.service || 'General Care'
    result[service] = (result[service] ?? 0) + 1
    return result
  }, {})

  const busiestService = Object.entries(serviceCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'No active service'

  const completionRate = totalPatients > 0
    ? Math.round((tokens.filter((token) => token.status === 'Completed').length / totalPatients) * 100)
    : 0

  const recommendedAction = emergencyFlags > 0
    ? 'Escalate emergency and urgent triage before standard queue entries.'
    : waitingNow > 0
      ? 'Keep the waiting line moving with faster room assignment and registration.'
      : 'Queue is stable. Monitor patient arrivals and appointment flow.'

  return {
    totalPatients,
    waitingNow,
    checkedIn,
    emergencyFlags,
    avgWaitMinutes,
    nextToken,
    busiestService,
    completionRate,
    recommendedAction,
  }
}

function escapeCsvValue(value: string | number | undefined): string {
  const raw = String(value ?? '')
  return /[",\r\n]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw
}

export function buildQueueCsv(tokens: QueueToken[]): string {
  const header = ['token', 'patientName', 'service', 'status', 'triageLevel', 'triageScore', 'issuedAt', 'complaint']

  const rows = tokens.map((token) => [
    token.token,
    token.patientName,
    token.service,
    token.status,
    token.checkInData?.triageLevel ?? 'N/A',
    token.checkInData?.triageScore ?? 0,
    token.issuedAt,
    token.complaint,
  ])

  return [header, ...rows]
    .map((row) => row.map((cell) => escapeCsvValue(cell)).join(','))
    .join('\n')
}

export type EmergencyAnalysis = {
  status: 'EMERGENCY_RED' | 'URGENT_AMBER' | 'SAFE_GREEN'
  color: 'red' | 'amber' | 'green'
  badgeLabel: string
  title: string
  explanation: string
  directive: string
  actionPill: string
}

export function evaluateSymptomEmergencyStatus(
  complaintText: string,
  triageLevel?: string,
  triageScore?: number,
  vitals?: QueueToken['checkInData'] extends undefined ? never : NonNullable<QueueToken['checkInData']>['vitals']
): EmergencyAnalysis {
  const text = (complaintText || '').toLowerCase()

  // Normal or mild chest symptoms are explicitly NOT emergencies
  const isNormalOrMildChest =
    text.includes('normal chest pain') ||
    text.includes('mild chest pain') ||
    text.includes('slight chest pain') ||
    text.includes('minor chest pain') ||
    text.includes('routine chest pain') ||
    text.includes('dull chest pain') ||
    text.includes('low chest pain') ||
    text.includes('normal chest')

  // 1. Triage level checks
  const isTriageEmergency = triageLevel === 'Emergency' || (triageScore !== undefined && triageScore >= 75)
  const isTriageUrgent = triageLevel === 'Urgent' || (triageScore !== undefined && triageScore >= 45)

  // 2. High acuity Red Flag emergency terms (Trigger immediate Priority #1 queue fast-track)
  // ONLY high/heavy/severe/crushing chest pain is an emergency. Plain or normal chest pain is not.
  const redFlagTerms = [
    // High / Heavy chest pain & cardiac crisis
    'high chest pain',
    'heavy chest pain',
    'severe chest pain',
    'crushing chest pain',
    'crushing pain',
    'extreme chest pain',
    'critical chest pain',
    'heart attack',
    'cardiac arrest',
    'angina',
    'chest pain and difficulty breathing',
    'chest pain and heavy breathing',
    'chest pain with shortness of breath',

    // Heavy breathing problems & respiratory distress
    'heavy breathing',
    'heavy breath',
    'breathing problem',
    'heavy breating', // common phonetic typo
    'breating problem',
    'difficulty breathing',
    'shortness of breath',
    'cannot breathe',
    'asthma attack',
    'gasping for air',
    'gasping',
    'respiratory distress',
    'choking',

    // Accidents & Acute Trauma
    'accident',
    'accedent', // user typo
    'road accident',
    'car accident',
    'bike accident',
    'vehicle accident',
    'motorcycle accident',
    'trauma',
    'severe injury',
    'fall injury',
    'hit by car',

    // Fractures & Broken Bones (Moved to Emergency Priority #1)
    'fracture',
    'faction', // user typo
    'bone fracture',
    'broken bone',
    'compound fracture',
    'open fracture',
    'broken arm',
    'broken leg',

    // Head / Forehead Bleeding & Cranial Trauma
    'blood from forehead',
    'blood from fourhead', // user typo
    'blood from head',
    'head bleeding',
    'forehead bleeding',
    'bleeding head',
    'bleeding forehead',
    'head injury',
    'skull bleeding',
    'forehead cut',
    'brain injury',
    'severe bleeding',

    // General Emergency, Neurological & Anaphylaxis
    'emergency',
    'medical emergency',
    'critical emergency',
    'life threatening',
    'stroke',
    'facial droop',
    'slurred speech',
    'unconscious',
    'fainting',
    'syncope',
    'seizure',
    'anaphylaxis',
    'severe allergic',
    'cyanosis',
    'coughing blood',
  ]

  // 3. Urgent Amber terms (Expedited but non-immediate; includes moderate/unspecified chest discomfort)
  const urgentTerms = [
    'chest pain',
    'chest tightness',
    'chest discomfort',
    'chest pressure',
    'high fever',
    'chills',
    'deep cut',
    'burn',
    'severe vomiting',
    'dehydration',
    'acute abdominal pain',
    'eye injury',
    'sudden vision loss',
    'severe tooth infection',
    'asthma',
  ]

  const matchesRed = !isNormalOrMildChest && (isTriageEmergency || redFlagTerms.some((term) => text.includes(term)))
  const matchesAmber = !matchesRed && !isNormalOrMildChest && (isTriageUrgent || urgentTerms.some((term) => text.includes(term)))

  // Check vitals if provided
  let vitalsEmergency = false
  if (vitals) {
    const spo2 = Number.parseInt((vitals.oxygenLevel || '').replace(/[^\d]/g, ''), 10)
    if (!Number.isNaN(spo2) && spo2 > 0 && spo2 < 93) vitalsEmergency = true
    const bp = vitals.bloodPressure || ''
    if (bp.includes('/')) {
      const [sys] = bp.split('/').map((s) => Number.parseInt(s.trim(), 10))
      if (!Number.isNaN(sys) && sys >= 180) vitalsEmergency = true
    }
  }

  if (matchesRed || vitalsEmergency) {
    return {
      status: 'EMERGENCY_RED',
      color: 'red',
      badgeLabel: '🔴 EMERGENCY (RED LEVEL) · IMMEDIATE MEDICAL ATTENTION',
      title: 'Emergency Condition Flagged',
      explanation: 'Clinical assessment detected acute high-acuity symptoms (potential cardiac, respiratory, or hemodynamic risk).',
      directive: 'DO NOT wait at home. Proceed directly to Emergency Resuscitation / Priority Triage Desk immediately!',
      actionPill: 'IMMEDIATE EMERGENCY INTAKE',
    }
  }

  if (matchesAmber) {
    return {
      status: 'URGENT_AMBER',
      color: 'amber',
      badgeLabel: '🟡 URGENT (AMBER LEVEL) · EXPEDITED APPOINTMENT',
      title: 'Urgent Care Priority Assigned',
      explanation: 'Symptoms indicate acute discomfort requiring expedited clinical evaluation today.',
      directive: 'Prepare to depart early. Proceed to clinic as soon as your departure window opens.',
      actionPill: 'EXPEDITED CARE INTAKE',
    }
  }

  return {
    status: 'SAFE_GREEN',
    color: 'green',
    badgeLabel: '🟢 NON-EMERGENCY (GREEN LEVEL) · SAFE TO WAIT',
    title: 'Safe to Wait at Home (Non-Emergency)',
    explanation: 'Clinical evaluation indicates standard, non-critical symptoms with no acute red-flag emergency risks.',
    directive: 'You can comfortably relax at home until the live departure countdown reaches zero.',
    actionPill: 'STANDARD APPOINTMENT PACING',
  }
}

/**
 * Checks whether a given queue token qualifies as an acute emergency that requires
 * immediate clinical fast-tracking to Position #1.
 */
export function isEmergencyToken(token: QueueToken): boolean {
  if (token.isEmergencyPriority) return true
  const complaint = token.complaint || ''
  return evaluateSymptomEmergencyStatus(complaint).status === 'EMERGENCY_RED'
}

/**
 * Sorts queue tokens according to clinical triage:
 * 1. Emergency patients (flagged via acute symptoms or triage) are prioritized to the very front (Priority #1 fast-track).
 *    If multiple emergencies exist, they are ordered FIFO among themselves by issuedAt.
 * 2. Routine patients follow in FIFO order by issuedAt.
 */
export function sortQueueTokensByTriagePriority(tokens: QueueToken[]): QueueToken[] {
  return [...tokens].sort((a, b) => {
    const aIsEm = isEmergencyToken(a)
    const bIsEm = isEmergencyToken(b)

    // Emergency cases jump ahead to Priority #1
    if (aIsEm && !bIsEm) return -1
    if (!aIsEm && bIsEm) return 1

    // If both are emergency or both are routine, maintain FIFO by issuedAt
    return new Date(a.issuedAt).getTime() - new Date(b.issuedAt).getTime()
  })
}

/**
 * Calculates how many acute emergency patients are prioritized ahead of a given routine token.
 */
export function getEmergencyAheadCount(targetToken: QueueToken, allTokens: QueueToken[]): number {
  if (isEmergencyToken(targetToken)) return 0
  const activeServiceQueue = sortQueueTokensByTriagePriority(
    allTokens.filter(
      (entry) =>
        entry.service === targetToken.service &&
        !entry.isExpired &&
        entry.status !== 'Completed' &&
        entry.status !== 'Cancelled' &&
        entry.status !== 'Expired'
    )
  )
  const targetIndex = activeServiceQueue.findIndex((entry) => entry.id === targetToken.id)
  if (targetIndex <= 0) return 0
  return activeServiceQueue.slice(0, targetIndex).filter(isEmergencyToken).length
}

export function formatCountdownClock(seconds: number): {
  hours: string
  minutes: string
  seconds: string
  formatted: string
  totalSeconds: number
} {
  const safeSec = Math.max(0, Math.floor(seconds))
  const h = Math.floor(safeSec / 3600)
  const m = Math.floor((safeSec % 3600) / 60)
  const s = safeSec % 60
  const pad = (n: number) => n.toString().padStart(2, '0')
  return {
    hours: pad(h),
    minutes: pad(m),
    seconds: pad(s),
    formatted: `${pad(h)}:${pad(m)}:${pad(s)}`,
    totalSeconds: safeSec,
  }
}

export type TurnPrediction = {
  token: string
  service: string
  positionInQueue: number
  patientsAhead: number
  avgServiceMinutes: number
  predictedWaitMinutes: number
  predictedTurnTime: string // e.g. "3:45 PM"
  predictedTurnTimestamp: number
  recommendedArrivalTime: string // e.g. "3:30 PM" (15m buffer)
  recommendedArrivalTimestamp: number
  recommendedDepartureTime: string // e.g. "3:10 PM" (travelBuffer)
  recommendedDepartureTimestamp: number
  travelBufferMinutes: number
  arrivalStatus: 'stay_home' | 'prepare_to_leave' | 'head_to_clinic' | 'at_clinic_ready'
  statusBadge: {
    label: string
    color: string
    bg: string
    border: string
    description: string
  }
  emergencyOffsetMinutes: number
  queueCongestion: 'Low' | 'Moderate' | 'High'
  readinessChecklist: string[]
  emergencyAnalysis: EmergencyAnalysis
  isEmergency: boolean
  departureCountdownSeconds: number
  turnCountdownSeconds: number
  countdownClock: {
    hours: string
    minutes: string
    seconds: string
    formatted: string
    totalSeconds: number
  }
  emergenciesAheadCount: number
  emergencyTriageBufferMinutes: number
  isQueueDelayedByEmergency: boolean
  emergencyTriageNotice?: string
}

export function predictPatientTurnTime(
  token: QueueToken,
  allTokens: QueueToken[],
  travelBufferMinutes: number = 20,
  referenceTime: number = Date.now()
): TurnPrediction | null {
  if (
    token.isExpired ||
    token.status === 'Completed' ||
    token.status === 'Cancelled' ||
    token.status === 'Expired'
  ) {
    return null
  }

  // 0. AI Symptom Analysis (Red vs Green / Amber)
  const complaintText = token.complaint || token.checkInData?.chiefComplaint || ''
  const emergencyAnalysis = evaluateSymptomEmergencyStatus(
    complaintText,
    token.checkInData?.triageLevel,
    token.checkInData?.triageScore,
    token.checkInData?.vitals
  )
  const isEmergency = emergencyAnalysis.status === 'EMERGENCY_RED'

  // 1. Filter active tokens in the same department/service
  const serviceTokens = allTokens.filter(
    (entry) =>
      entry.service === token.service &&
      !entry.isExpired &&
      entry.status !== 'Completed' &&
      entry.status !== 'Cancelled' &&
      entry.status !== 'Expired'
  )

  // Sort by triage priority: emergency waiting patients first (Priority #1 fast-track), then routine waiting FIFO
  const sortedQueue = sortQueueTokensByTriagePriority(serviceTokens)

  const tokenIndex = sortedQueue.findIndex((entry) => entry.id === token.id)
  const positionInQueue = tokenIndex < 0 ? 1 : tokenIndex + 1

  // Patients strictly ahead of this patient who are waiting or currently in consult
  const patientsAhead = Math.max(0, positionInQueue - 1)

  // Emergency triage buffer calculation:
  // If this is a routine patient, count how many acute emergency cases are ahead of them
  const emergenciesAheadCount = !isEmergency && tokenIndex > 0
    ? sortedQueue.slice(0, tokenIndex).filter(isEmergencyToken).length
    : 0
  const emergencyTriageBufferMinutes = emergenciesAheadCount * 12
  const isQueueDelayedByEmergency = emergenciesAheadCount > 0

  // Department-specific average consult duration
  const serviceLower = (token.service || '').toLowerCase()
  let avgServiceMinutes = 10
  if (serviceLower.includes('cardio') || serviceLower.includes('heart')) {
    avgServiceMinutes = 14
  } else if (serviceLower.includes('dental')) {
    avgServiceMinutes = 15
  } else if (serviceLower.includes('eye') || serviceLower.includes('vision') || serviceLower.includes('ophthalmology')) {
    avgServiceMinutes = 8
  } else if (serviceLower.includes('pediatric')) {
    avgServiceMinutes = 11
  } else if (serviceLower.includes('ortho')) {
    avgServiceMinutes = 12
  } else if (serviceLower.includes('emergency')) {
    avgServiceMinutes = 18
  }

  // Emergency or Urgent patients ahead delay standard queue entries
  const urgentAheadCount = sortedQueue
    .slice(0, tokenIndex >= 0 ? tokenIndex : 0)
    .filter((entry) => {
      const triage = entry.checkInData?.triageLevel
      const score = entry.checkInData?.triageScore ?? 0
      return triage === 'Emergency' || triage === 'Urgent' || score >= 70
    }).length
  const emergencyOffsetMinutes = urgentAheadCount * 4

  // Time elapsed since token issuance
  const issuedTimestamp = new Date(token.issuedAt).getTime()
  const elapsedMinutes = Number.isFinite(issuedTimestamp) && referenceTime > issuedTimestamp
    ? Math.floor((referenceTime - issuedTimestamp) / 60000)
    : 0

  // Calculate gross wait minutes (accounting for patients ahead + emergency stabilization buffer)
  const grossWaitMinutes = (patientsAhead * avgServiceMinutes) + emergencyOffsetMinutes + emergencyTriageBufferMinutes

  // If patient already checked in / in progress:
  let remainingWaitMinutes: number
  if (isEmergency) {
    // High-acuity emergency: fast-track to immediate resuscitation / triage
    remainingWaitMinutes = 1
  } else if (token.isCheckedIn || token.status === 'In progress') {
    remainingWaitMinutes = token.status === 'In progress' ? 1 : Math.max(2, 5 - elapsedMinutes)
  } else if (patientsAhead === 0) {
    remainingWaitMinutes = Math.max(2, 6 - elapsedMinutes)
  } else {
    remainingWaitMinutes = Math.max(4, grossWaitMinutes - Math.min(elapsedMinutes, grossWaitMinutes - 4))
  }

  const predictedTurnTimestamp = isEmergency
    ? referenceTime + 60000
    : referenceTime + (remainingWaitMinutes * 60 * 1000)
  // Recommended arrival at clinic waiting area: 15 minutes before turn, or right now if < 15m
  const recommendedArrivalTimestamp = isEmergency
    ? referenceTime
    : Math.max(referenceTime, predictedTurnTimestamp - (15 * 60 * 1000))
  // Recommended departure from home: recommendedArrivalTimestamp - travelBufferMinutes
  const recommendedDepartureTimestamp = isEmergency
    ? referenceTime
    : Math.max(referenceTime, recommendedArrivalTimestamp - (travelBufferMinutes * 60 * 1000))

  const formatTime = (ts: number) => {
    const d = new Date(ts)
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }

  const predictedTurnTime = isEmergency ? 'Immediate' : formatTime(predictedTurnTimestamp)
  const recommendedArrivalTime = isEmergency ? 'Immediate' : formatTime(recommendedArrivalTimestamp)
  const recommendedDepartureTime = isEmergency ? 'Now' : formatTime(recommendedDepartureTimestamp)

  // Status categorization
  let arrivalStatus: TurnPrediction['arrivalStatus'] = 'stay_home'
  let statusBadge: TurnPrediction['statusBadge']

  if (isEmergency) {
    arrivalStatus = 'at_clinic_ready'
    statusBadge = {
      label: '🔴 EMERGENCY ALERT: DEPART FOR HOSPITAL IMMEDIATELY',
      color: 'text-red-900',
      bg: 'bg-red-50',
      border: 'border-red-400',
      description: emergencyAnalysis.directive,
    }
  } else if (patientsAhead <= 1 || token.isCheckedIn || remainingWaitMinutes <= 8) {
    arrivalStatus = 'at_clinic_ready'
    statusBadge = {
      label: 'Be at Waiting Lounge Now',
      color: 'text-emerald-800',
      bg: 'bg-emerald-50',
      border: 'border-emerald-300',
      description: patientsAhead === 0
        ? 'You are next in line! Stay close to the consultation room.'
        : 'Only 1 patient ahead. Please be seated in the clinic waiting area.',
    }
  } else if (referenceTime >= recommendedDepartureTimestamp) {
    arrivalStatus = 'head_to_clinic'
    statusBadge = {
      label: 'Depart for Clinic Now',
      color: 'text-amber-900',
      bg: 'bg-amber-50',
      border: 'border-amber-300',
      description: `Leave home now to arrive comfortably by ${recommendedArrivalTime} (~${remainingWaitMinutes} mins remaining).`,
    }
  } else if (referenceTime >= recommendedDepartureTimestamp - (10 * 60 * 1000)) {
    arrivalStatus = 'prepare_to_leave'
    statusBadge = {
      label: 'Prepare to Leave Soon',
      color: 'text-indigo-900',
      bg: 'bg-indigo-50',
      border: 'border-indigo-300',
      description: `Gather your medical documents and prepare to depart around ${recommendedDepartureTime}.`,
    }
  } else {
    arrivalStatus = 'stay_home'
    statusBadge = {
      label: 'Stay at Home / Relax',
      color: 'text-teal-900',
      bg: 'bg-teal-50',
      border: 'border-teal-200',
      description: `Ample buffer remaining (~${remainingWaitMinutes} mins). Leave home around ${recommendedDepartureTime}.`,
    }
  }

  const queueCongestion: TurnPrediction['queueCongestion'] =
    patientsAhead > 6 || urgentAheadCount >= 2 ? 'High' : patientsAhead > 3 ? 'Moderate' : 'Low'

  const readinessChecklist = [
    'Have a valid photo ID and hospital registration pass ready',
    'List all current medications, vitamins, and supplements',
    'Note when your symptoms started and any triggers or relief factors',
    isEmergency ? 'Report directly to Emergency Desk without waiting' : `Check in at reception 10-15 minutes prior to ${predictedTurnTime}`,
  ]

  const departureCountdownSeconds = isEmergency
    ? 0
    : Math.max(0, Math.floor((recommendedDepartureTimestamp - referenceTime) / 1000))
  const turnCountdownSeconds = isEmergency
    ? 0
    : Math.max(0, Math.floor((predictedTurnTimestamp - referenceTime) / 1000))
  const countdownClock = formatCountdownClock(departureCountdownSeconds)

  let emergencyTriageNotice: string | undefined
  if (isEmergency) {
    emergencyTriageNotice = '🚨 Priority #1 Emergency Fast-Track: Critical high-acuity condition flagged by Clinical Triage. Proceed directly for immediate clinical evaluation.'
  } else if (isQueueDelayedByEmergency) {
    emergencyTriageNotice = `⚠️ Emergency Triage in Progress: ${emergenciesAheadCount} critical emergency case(s) prioritized ahead. Your countdown has been dynamically updated by +${emergencyTriageBufferMinutes}m.`
  }

  return {
    token: token.token,
    service: token.service,
    positionInQueue,
    patientsAhead,
    avgServiceMinutes,
    predictedWaitMinutes: remainingWaitMinutes,
    predictedTurnTime,
    predictedTurnTimestamp,
    recommendedArrivalTime,
    recommendedArrivalTimestamp,
    recommendedDepartureTime,
    recommendedDepartureTimestamp,
    travelBufferMinutes,
    arrivalStatus,
    statusBadge,
    emergencyOffsetMinutes,
    queueCongestion,
    readinessChecklist,
    emergencyAnalysis,
    isEmergency,
    departureCountdownSeconds,
    turnCountdownSeconds,
    countdownClock,
    emergenciesAheadCount,
    emergencyTriageBufferMinutes,
    isQueueDelayedByEmergency,
    emergencyTriageNotice,
  }
}

export type DoctorFastSnapshot = {
  tokenId: string
  tokenCode: string
  patientName: string
  age: string
  service: string
  chiefComplaint: string
  triageLevel: 'Emergency' | 'Urgent' | 'Standard' | 'Low Priority'
  triageScore: number
  riskBand: 'emergency' | 'urgent' | 'normal'
  oneSentenceBrief: string
  vitals: {
    bp: { value: string; status: 'normal' | 'elevated' | 'high' | 'unrecorded' }
    hr: { value: string; status: 'normal' | 'tachycardia' | 'bradycardia' | 'unrecorded' }
    temp: { value: string; status: 'normal' | 'fever' | 'unrecorded' }
    spo2: { value: string; status: 'normal' | 'hypoxia' | 'unrecorded' }
    sugar: { value: string; status: 'normal' | 'high' | 'unrecorded' }
  }
  allergies?: string
  redFlags: string[]
  recommendedInvestigations: string[]
  priorityActions: string[]
  waitTimeMins: number
}

export function generateDoctorFastSnapshot(
  token: QueueToken,
  patientAccount?: PatientAccount,
  referenceTime = Date.now()
): DoctorFastSnapshot {
  const checkIn = token.checkInData
  const vitals = checkIn?.vitals || {
    bloodPressure: patientAccount?.bloodPressure || '',
    heartRate: patientAccount?.heartRate || '',
    temperature: patientAccount?.bodyTemperature || '',
    oxygenLevel: patientAccount?.oxygenLevel || '',
    bloodSugar: patientAccount?.bloodSugar || '',
  }

  // BP Parsing
  let bpStatus: 'normal' | 'elevated' | 'high' | 'unrecorded' = 'unrecorded'
  const bpVal = vitals.bloodPressure || ''
  if (bpVal.includes('/')) {
    const [sys, dia] = bpVal.split('/').map((s) => Number.parseInt(s.trim(), 10))
    if (!Number.isNaN(sys) && !Number.isNaN(dia)) {
      if (sys >= 160 || dia >= 100) bpStatus = 'high'
      else if (sys >= 135 || dia >= 85) bpStatus = 'elevated'
      else bpStatus = 'normal'
    }
  }

  // HR Parsing
  let hrStatus: 'normal' | 'tachycardia' | 'bradycardia' | 'unrecorded' = 'unrecorded'
  const hrNum = Number.parseInt((vitals.heartRate || '').replace(/[^\d]/g, ''), 10)
  if (!Number.isNaN(hrNum)) {
    if (hrNum > 100) hrStatus = 'tachycardia'
    else if (hrNum < 55) hrStatus = 'bradycardia'
    else hrStatus = 'normal'
  }

  // Temp Parsing
  let tempStatus: 'normal' | 'fever' | 'unrecorded' = 'unrecorded'
  const tempNum = Number.parseFloat((vitals.temperature || '').replace(/[^\d.]/g, ''))
  if (!Number.isNaN(tempNum)) {
    if (tempNum > 50 ? tempNum >= 100.4 : tempNum >= 38.0) tempStatus = 'fever'
    else tempStatus = 'normal'
  }

  // SpO2 Parsing
  let spo2Status: 'normal' | 'hypoxia' | 'unrecorded' = 'unrecorded'
  const spo2Num = Number.parseInt((vitals.oxygenLevel || '').replace(/[^\d]/g, ''), 10)
  if (!Number.isNaN(spo2Num)) {
    if (spo2Num < 94) spo2Status = 'hypoxia'
    else spo2Status = 'normal'
  }

  // Blood sugar Parsing
  let sugarStatus: 'normal' | 'high' | 'unrecorded' = 'unrecorded'
  const sugarNum = Number.parseInt((vitals.bloodSugar || '').replace(/[^\d]/g, ''), 10)
  if (!Number.isNaN(sugarNum)) {
    if (sugarNum > 180) sugarStatus = 'high'
    else sugarStatus = 'normal'
  }

  const triageLevel = checkIn?.triageLevel || 'Standard'
  const triageScore = checkIn?.triageScore ?? (triageLevel === 'Emergency' ? 88 : triageLevel === 'Urgent' ? 65 : 25)
  const riskBand = triageScore >= 75 || triageLevel === 'Emergency'
    ? 'emergency'
    : triageScore >= 45 || triageLevel === 'Urgent'
      ? 'urgent'
      : 'normal'

  const complaint = token.complaint || checkIn?.chiefComplaint || 'General check-up'
  const ageStr = token.age || patientAccount?.age || 'Adult'
  const issuedTime = new Date(token.issuedAt).getTime()
  const waitTimeMins = Number.isFinite(issuedTime) && referenceTime > issuedTime
    ? Math.max(0, Math.floor((referenceTime - issuedTime) / 60000))
    : 0

  // 1-Sentence AI Brief
  const vitalsIssues: string[] = []
  if (bpStatus === 'high') vitalsIssues.push(`severe BP ${bpVal}`)
  else if (bpStatus === 'elevated') vitalsIssues.push(`elevated BP ${bpVal}`)
  if (hrStatus === 'tachycardia') vitalsIssues.push(`tachycardic HR ${hrNum} bpm`)
  if (tempStatus === 'fever') vitalsIssues.push(`fever ${vitals.temperature}`)
  if (spo2Status === 'hypoxia') vitalsIssues.push(`low SpO2 ${spo2Num}%`)

  const vitalsSummary = vitalsIssues.length > 0 ? ` [${vitalsIssues.join(', ')}]` : ''
  const oneSentenceBrief = `${ageStr}yo presents with ${complaint}${vitalsSummary}; triage acuity ${triageLevel} (${triageScore}/100).`

  const redFlags: string[] = []
  if (spo2Status === 'hypoxia') redFlags.push('Hypoxia alert: SpO2 < 94% requires supplemental O2 evaluation')
  if (bpStatus === 'high') redFlags.push('Severe Hypertension: Monitor for end-organ signs')
  if (hrStatus === 'tachycardia') redFlags.push('Tachycardia: Check ECG and hydration status')
  if (complaint.toLowerCase().includes('chest') || complaint.toLowerCase().includes('heart')) {
    redFlags.push('Acute chest presentation: Stat 12-lead ECG protocol')
  }

  const allergies = patientAccount?.allergies || (patientAccount?.medicalNotes?.includes('Allerg') ? patientAccount.medicalNotes : undefined)

  const recommendedInvestigations: string[] = []
  if (complaint.toLowerCase().includes('chest') || bpStatus === 'high') {
    recommendedInvestigations.push('12-lead Electrocardiogram (ECG)')
    recommendedInvestigations.push('Cardiac Troponin I/T biomarkers')
  } else if (tempStatus === 'fever') {
    recommendedInvestigations.push('Complete Blood Count (CBC) with differential')
    recommendedInvestigations.push('Urinalysis / Rapid Strep test as indicated')
  } else {
    recommendedInvestigations.push('Standard vitals baseline check')
  }

  const priorityActions: string[] = [
    `Confirm chief complaint: "${complaint}"`,
    vitalsIssues.length > 0 ? `Re-assess critical vitals (${vitalsIssues[0]})` : 'Review patient medication history',
    'Document clinical assessment in SOAP format',
  ]

  return {
    tokenId: token.id,
    tokenCode: token.token,
    patientName: token.patientName,
    age: ageStr,
    service: token.service,
    chiefComplaint: complaint,
    triageLevel,
    triageScore,
    riskBand,
    oneSentenceBrief,
    vitals: {
      bp: { value: bpVal || 'N/A', status: bpStatus },
      hr: { value: vitals.heartRate || 'N/A', status: hrStatus },
      temp: { value: vitals.temperature || 'N/A', status: tempStatus },
      spo2: { value: vitals.oxygenLevel || 'N/A', status: spo2Status },
      sugar: { value: vitals.bloodSugar || 'N/A', status: sugarStatus },
    },
    allergies,
    redFlags,
    recommendedInvestigations,
    priorityActions,
    waitTimeMins,
  }
}
