import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PatientVitals } from '../types'
import {
  analyzePatientSymptoms,
  analyzePatientSymptomsAsync,
  analyzeVitalsAndTriage,
  getTriageRiskRating,
  validateOpenAIKey,
  formatSoapNoteText,
  getStoredOpenAIKey,
  isOpenAiKeyFromEnv,
} from './aiService'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const normalVitals: PatientVitals = {
  bloodPressure: '120/80',
  heartRate: '75 bpm',
  temperature: '37.0 °C',
  oxygenLevel: '98 %',
}

describe('AI triage risk rating', () => {
  it('flags red-flag symptoms as emergency and converts the score to a 10-point rating', () => {
    const triage = analyzeVitalsAndTriage(normalVitals, '35', 'Severe chest pain and difficulty breathing')

    expect(triage.triageLevel).toBe('Emergency')
    expect(getTriageRiskRating(triage.triageScore)).toEqual({
      scoreOutOfTen: '8.8',
      band: 'emergency',
      label: 'Serious - immediate review',
    })
  })

  it('keeps normal vitals and a routine complaint in the green screening band', () => {
    const triage = analyzeVitalsAndTriage(normalVitals, '35', 'Routine health check')

    expect(triage.triageLevel).toBe('Low Priority')
    expect(getTriageRiskRating(triage.triageScore).band).toBe('normal')
  })

  it('classifies normal chest pain as Low risk Standard triage (non-emergency)', () => {
    const analysis = analyzePatientSymptoms('normal chest pain', '40')
    expect(analysis.riskLevel).toBe('Low')
    expect(analysis.triageCategory).toBe('Standard')
    expect(analysis.riskScore).toBeLessThanOrEqual(30)
  })

  it('classifies high chest pain as Critical risk Emergency triage', () => {
    const analysis = analyzePatientSymptoms('high chest pain', '40')
    expect(analysis.riskLevel).toBe('Critical')
    expect(analysis.triageCategory).toBe('Emergency')
    expect(analysis.riskScore).toBeGreaterThanOrEqual(75)
  })
})

describe('validateOpenAIKey', () => {
  it('returns valid: false when key is empty or whitespace', async () => {
    const res = await validateOpenAIKey('   ')
    expect(res.valid).toBe(false)
    expect(res.message).toBe('Please enter an OpenAI API key (starts with "sk-").')
  })

  it('returns valid: true when OpenAI API responds with 200', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'gpt-4o-mini' }] }),
    }))

    const res = await validateOpenAIKey('sk-valid-test-key-12345')
    expect(res.valid).toBe(true)
    expect(res.message).toContain('validated successfully')
  })

  it('returns valid: false with message when OpenAI API returns 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'Incorrect API key provided' } }),
    }))

    const res = await validateOpenAIKey('sk-invalid-test-key')
    expect(res.valid).toBe(false)
    expect(res.message).toBe('Incorrect API key provided')
  })
})

describe('getStoredOpenAIKey and environment resolution', () => {
  it('reads key from VITE_OPENAI_API_KEY environment variable', () => {
    vi.stubEnv('VITE_OPENAI_API_KEY', 'sk-env-test-key-123')
    expect(getStoredOpenAIKey()).toBe('sk-env-test-key-123')
    expect(isOpenAiKeyFromEnv()).toBe(true)
  })

  it('reads key from OPENAI_API_KEY environment variable', () => {
    vi.stubEnv('VITE_OPENAI_API_KEY', '')
    vi.stubEnv('OPENAI_API_KEY', 'sk-proj-test-key-456')
    expect(getStoredOpenAIKey()).toBe('sk-proj-test-key-456')
    expect(isOpenAiKeyFromEnv()).toBe(true)
  })

  it('ignores placeholder keys like your_openai_api_key_here', () => {
    vi.stubEnv('VITE_OPENAI_API_KEY', 'your_openai_api_key_here')
    vi.stubEnv('OPENAI_API_KEY', 'your_openai_api_key_here')
    expect(isOpenAiKeyFromEnv()).toBe(false)
  })
})

describe('formatSoapNoteText', () => {
  it('returns empty string if soap note is undefined', () => {
    expect(formatSoapNoteText(undefined)).toBe('')
  })

  it('formats structured SOAP note into labeled plain text', () => {
    const soap = {
      subjective: 'Patient reports persistent headache for 3 days.',
      objective: 'BP 120/80, Alert and oriented x3, no focal neuro deficits.',
      assessment: 'Tension headache vs early migraine.',
      plan: 'Hydration, oral NSAIDs, return if visual changes occur.',
    }

    const text = formatSoapNoteText(soap)
    expect(text).toContain('=== CLINICAL SOAP NOTE ===')
    expect(text).toContain('[S - SUBJECTIVE]')
    expect(text).toContain('[O - OBJECTIVE]')
    expect(text).toContain('[A - ASSESSMENT]')
    expect(text).toContain('[P - PLAN]')
    expect(text).toContain('Patient reports persistent headache for 3 days.')
  })
})

describe('dual audience AI guidance', () => {
  it('provides complete patient guidance and doctor guidance even when running offline', async () => {
    const result = await analyzePatientSymptomsAsync('Severe chest tightness and breathing difficulty', '55')

    expect(result.patientGuidance).toBeDefined()
    expect(result.patientGuidance?.plainSummary).toBeTruthy()
    expect(result.patientGuidance?.immediateSteps.length).toBeGreaterThan(0)
    expect(result.patientGuidance?.redFlagWarnings.length).toBeGreaterThan(0)
    expect(result.patientGuidance?.questionsForDoctor.length).toBeGreaterThan(0)

    expect(result.doctorGuidance).toBeDefined()
    expect(result.doctorGuidance?.clinicalImpression).toBeTruthy()
    expect(result.doctorGuidance?.differentialDiagnosis.length).toBeGreaterThan(0)
    expect(result.doctorGuidance?.recommendedInvestigations.length).toBeGreaterThan(0)
    expect(result.doctorGuidance?.clinicalPlan.length).toBeGreaterThan(0)
    expect(result.doctorGuidance?.soapNote?.subjective).toBeTruthy()
    expect(result.doctorGuidance?.soapNote?.plan).toBeTruthy()
  })

  it('parses dual guidance from a successful OpenAI live API response', async () => {
    const fakeOpenAiResponse = {
      choices: [
        {
          message: {
            content: JSON.stringify({
              symptomSummary: 'Acute left-sided chest pain with diaphoresis',
              riskScore: 88,
              riskLevel: 'Critical',
              triageCategory: 'Emergency',
              recommendedDepartment: 'Emergency Cardiology',
              redFlags: ['Radiation to left arm', 'Diaphoresis'],
              recommendations: ['Immediate ECG', 'Oxygen via nasal cannula'],
              suggestedAction: 'Route to resuscitation bay immediately',
              patientGuidance: {
                plainSummary: 'Your chest symptoms need urgent medical evaluation right now.',
                immediateSteps: ['Sit down and rest', 'Notify nurse immediately'],
                redFlagWarnings: ['Pain spreading to jaw or arm', 'Fainting'],
                questionsForDoctor: ['Do I need an ECG?', 'Is this heart related?'],
              },
              doctorGuidance: {
                clinicalImpression: 'Possible Acute Coronary Syndrome requiring stat workup.',
                differentialDiagnosis: ['STEMI', 'NSTEMI', 'Unstable Angina'],
                recommendedInvestigations: ['Stat 12-lead ECG', 'Troponin I/T', 'CXR'],
                clinicalPlan: ['Resuscitation bay', 'Aspirin 300mg', 'Cardiology consult'],
                soapNote: {
                  subjective: '58yo presenting with sudden onset acute chest tightness.',
                  objective: 'Diaphoretic, distressed.',
                  assessment: 'Acute chest pain - rule out ACS.',
                  plan: 'ECG within 10 min, cardiac markers, IV access.',
                },
              },
            }),
          },
        },
      ],
    }

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => fakeOpenAiResponse,
    }))

    const result = await analyzePatientSymptomsAsync(
      'Left chest pressure radiating to arm',
      '58',
      'sk-mock-key-for-test',
      normalVitals
    )

    expect(result.source).toBe('openai')
    expect(result.recommendedDepartment).toBe('Emergency Cardiology')
    expect(result.patientGuidance?.plainSummary).toBe('Your chest symptoms need urgent medical evaluation right now.')
    expect(result.doctorGuidance?.clinicalImpression).toBe('Possible Acute Coronary Syndrome requiring stat workup.')
    expect(result.doctorGuidance?.soapNote?.assessment).toBe('Acute chest pain - rule out ACS.')
  })
})

describe('live AI provider fallback', () => {
  it('labels an OpenAI authentication failure as offline and preserves the reason', async () => {
    vi.stubEnv('VITE_GEMINI_API_KEY', '')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'Invalid API key' } }),
    }))

    const result = await analyzePatientSymptomsAsync('Routine checkup', '35', 'test-key')

    expect(result.source).toBe('offline')
    expect(result.providerError).toBe('Invalid API key')
  })
})
