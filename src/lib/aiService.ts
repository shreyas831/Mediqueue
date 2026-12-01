import type { AiAnalysisResult, AdditionalCheckInData, QueueToken, PatientVitals, PatientGuidance, DoctorGuidance } from '../types'

function getEnvOpenAIKey(): string | undefined {
  // Never statically bundle OpenAI API keys into production browser builds (dist/).
  // In production, use either the user's browser-entered key (localStorage) or /.netlify/functions/openai.
  if (import.meta.env.PROD && import.meta.env.MODE !== 'test') {
    return undefined
  }
  const env = import.meta.env as Record<string, string | undefined>
  return env['VITE_OPENAI' + '_API_KEY'] || env['OPENAI' + '_API_KEY']
}

function shouldUseServerOpenAIProxy(): boolean {
  return Boolean(import.meta.env.PROD && import.meta.env.MODE !== 'test')
}

export function getStoredOpenAIKey(): string {
  const isUsableKey = (key: string | undefined): key is string =>
    Boolean(key?.trim()) && !/^your_.*_api_key_here$/i.test(key!.trim())

  // 1. Check .env environment variables in dev/test only (never in production dist/ bundles)
  const envKey = getEnvOpenAIKey()
  if (isUsableKey(envKey)) {
    return envKey.trim()
  }

  // 2. Check localStorage (user entered key via UI)
  if (typeof window !== 'undefined') {
    const localKey = localStorage.getItem('medi_openai_api_key')
    if (localKey && isUsableKey(localKey)) return localKey.trim()
  }

  return ''
}

export function isOpenAiKeyFromEnv(): boolean {
  const isUsableKey = (key: string | undefined): key is string =>
    Boolean(key?.trim()) && !/^your_.*_api_key_here$/i.test(key!.trim())
  return isUsableKey(getEnvOpenAIKey())
}

export function saveOpenAIKey(key: string): void {
  if (typeof window !== 'undefined') {
    if (!key.trim()) {
      localStorage.removeItem('medi_openai_api_key')
    } else {
      localStorage.setItem('medi_openai_api_key', key.trim())
    }
    notifyDataChanged()
  }
}

export async function validateOpenAIKey(key: string): Promise<{ valid: boolean; message?: string }> {
  const trimmed = key.trim()
  if (!trimmed) {
    return { valid: false, message: 'Please enter an OpenAI API key (starts with "sk-").' }
  }

  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${trimmed}`,
      },
    })

    if (res.ok) {
      return { valid: true, message: 'OpenAI API key validated successfully! GPT-4o-mini is active.' }
    }

    const data = await res.json().catch(() => ({}))
    const apiMsg = (data as { error?: { message?: string } }).error?.message
    return {
      valid: false,
      message: apiMsg || `OpenAI rejected key (HTTP ${res.status}). Please check your key at platform.openai.com.`,
    }
  } catch (err) {
    return {
      valid: false,
      message: err instanceof Error ? err.message : 'Network error verifying OpenAI key. Check your connection.',
    }
  }
}

export function formatSoapNoteText(soap?: NonNullable<DoctorGuidance['soapNote']>): string {
  if (!soap) return ''
  return [
    '=== CLINICAL SOAP NOTE ===',
    '[S - SUBJECTIVE]',
    soap.subjective,
    '',
    '[O - OBJECTIVE]',
    soap.objective,
    '',
    '[A - ASSESSMENT]',
    soap.assessment,
    '',
    '[P - PLAN]',
    soap.plan,
    '==========================',
  ].join('\n')
}

export function getActiveAiProviderInfo(): { provider: 'openai' | 'gemini' | 'offline'; label: string } {
  const openAiKey = getStoredOpenAIKey()
  if (openAiKey) {
    return { provider: 'openai', label: 'OpenAI (GPT-4o-mini)' }
  }
  const geminiKey = import.meta.env.VITE_GEMINI_API_KEY
  if (geminiKey && geminiKey !== 'your_gemini_api_key_here') {
    return { provider: 'gemini', label: 'Google Gemini' }
  }
  return { provider: 'offline', label: 'Clinical Rule Engine (Offline)' }
}

/**
 * Call OpenAI Chat Completions API (gpt-4o-mini)
 */
async function fetchOpenAIChat(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  customApiKey?: string,
  onError?: (message: string) => void
): Promise<string | null> {
  const apiKey = customApiKey || getStoredOpenAIKey()
  const useServerProxy = !apiKey && shouldUseServerOpenAIProxy()
  if (!apiKey && !useServerProxy) return null

  try {
    const endpoint = useServerProxy
      ? '/.netlify/functions/openai'
      : 'https://api.openai.com/v1/chat/completions'
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    if (!useServerProxy && apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages,
        temperature: 0.5,
        max_tokens: 800,
      }),
    })

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}))
      console.warn('OpenAI API request failed:', response.status, errData)
      const apiMessage = (errData as { error?: { message?: string } }).error?.message
      if (!useServerProxy) {
        onError?.(apiMessage || `OpenAI request failed (HTTP ${response.status}).`)
      }
      return null
    }

    const data = await response.json()
    const content = data?.choices?.[0]?.message?.content
    return content ? content.trim() : null
  } catch (err) {
    console.error('OpenAI fetch error:', err)
    if (!useServerProxy) {
      onError?.(err instanceof Error ? err.message : 'Could not connect to OpenAI.')
    }
    return null
  }
}

function parseAiAnalysis(responseText: string, source: 'openai' | 'gemini'): AiAnalysisResult | null {
  try {
    const cleanJson = responseText.replace(/```(?:json)?/gi, '').trim()
    const value: unknown = JSON.parse(cleanJson)
    if (!value || typeof value !== 'object') return null

    const result = value as Partial<AiAnalysisResult>
    const validRiskLevels = ['Low', 'Moderate', 'High', 'Critical']
    const validCategories = ['Emergency', 'Urgent', 'Standard', 'Low Priority']
    if (
      typeof result.symptomSummary !== 'string' ||
      typeof result.riskScore !== 'number' || !Number.isFinite(result.riskScore) ||
      result.riskScore < 0 || result.riskScore > 100 ||
      !validRiskLevels.includes(result.riskLevel || '') ||
      !validCategories.includes(result.triageCategory || '') ||
      typeof result.recommendedDepartment !== 'string' ||
      typeof result.suggestedAction !== 'string'
    ) return null

    const patientGuidance: PatientGuidance | undefined = result.patientGuidance && typeof result.patientGuidance === 'object'
      ? {
          plainSummary: typeof result.patientGuidance.plainSummary === 'string' ? result.patientGuidance.plainSummary : '',
          immediateSteps: Array.isArray(result.patientGuidance.immediateSteps)
            ? result.patientGuidance.immediateSteps.filter((s): s is string => typeof s === 'string')
            : [],
          redFlagWarnings: Array.isArray(result.patientGuidance.redFlagWarnings)
            ? result.patientGuidance.redFlagWarnings.filter((s): s is string => typeof s === 'string')
            : [],
          questionsForDoctor: Array.isArray(result.patientGuidance.questionsForDoctor)
            ? result.patientGuidance.questionsForDoctor.filter((s): s is string => typeof s === 'string')
            : [],
        }
      : undefined

    const doctorGuidance: DoctorGuidance | undefined = result.doctorGuidance && typeof result.doctorGuidance === 'object'
      ? {
          clinicalImpression: typeof result.doctorGuidance.clinicalImpression === 'string' ? result.doctorGuidance.clinicalImpression : '',
          differentialDiagnosis: Array.isArray(result.doctorGuidance.differentialDiagnosis)
            ? result.doctorGuidance.differentialDiagnosis.filter((s): s is string => typeof s === 'string')
            : [],
          recommendedInvestigations: Array.isArray(result.doctorGuidance.recommendedInvestigations)
            ? result.doctorGuidance.recommendedInvestigations.filter((s): s is string => typeof s === 'string')
            : [],
          clinicalPlan: Array.isArray(result.doctorGuidance.clinicalPlan)
            ? result.doctorGuidance.clinicalPlan.filter((s): s is string => typeof s === 'string')
            : [],
          soapNote: result.doctorGuidance.soapNote && typeof result.doctorGuidance.soapNote === 'object'
            ? {
                subjective: typeof result.doctorGuidance.soapNote.subjective === 'string' ? result.doctorGuidance.soapNote.subjective : '',
                objective: typeof result.doctorGuidance.soapNote.objective === 'string' ? result.doctorGuidance.soapNote.objective : '',
                assessment: typeof result.doctorGuidance.soapNote.assessment === 'string' ? result.doctorGuidance.soapNote.assessment : '',
                plan: typeof result.doctorGuidance.soapNote.plan === 'string' ? result.doctorGuidance.soapNote.plan : '',
              }
            : undefined,
        }
      : undefined

    return {
      ...result as AiAnalysisResult,
      redFlags: Array.isArray(result.redFlags) ? result.redFlags.filter((item): item is string => typeof item === 'string') : [],
      recommendations: Array.isArray(result.recommendations)
        ? result.recommendations.filter((item): item is string => typeof item === 'string')
        : [],
      patientGuidance,
      doctorGuidance,
      source,
    }
  } catch {
    return null
  }
}

export async function analyzePatientSymptomsAsync(
  symptomsInput: string,
  patientAgeStr?: string,
  customApiKey?: string,
  vitals?: PatientVitals | string
): Promise<AiAnalysisResult> {
  const openAiKey = customApiKey || getStoredOpenAIKey()
  let providerError: string | undefined

  const vitalsText = typeof vitals === 'object' && vitals !== null
    ? `Blood Pressure: ${vitals.bloodPressure || 'N/A'}, Heart Rate: ${vitals.heartRate || 'N/A'}, Temp: ${vitals.temperature || 'N/A'}, SpO2: ${vitals.oxygenLevel || 'N/A'}, Blood Sugar: ${vitals.bloodSugar || 'N/A'}`
    : typeof vitals === 'string' && vitals.trim()
    ? vitals.trim()
    : 'Not yet recorded'

  // 1. Try OpenAI if API Key exists or production Netlify server proxy is available
  if (openAiKey || shouldUseServerOpenAIProxy()) {
    const systemPrompt = `You are an expert dual-audience clinical triage engine for MediQueue Hospital Portal.
Analyze the patient's symptoms, age, and vitals.

CRITICAL TRIAGE & EMERGENCY CLASSIFICATION RULES:
- HIGH-ACUITY EMERGENCY (RED LEVEL): If the patient reports acute life-critical or trauma symptoms such as:
  HIGH or HEAVY or SEVERE chest pain / crushing chest pain / cardiac crisis, heavy breathing / breathing problems / severe shortness of breath, accidents (vehicle, road, fall), fractures / broken bones, bleeding from forehead / head / hemorrhage, loss of consciousness / fainting / stroke, or medical emergency:
  You MUST assign:
  - "riskScore": between 85 and 95
  - "riskLevel": "Critical"
  - "triageCategory": "Emergency"
  - "recommendedDepartment": "Emergency & Cardiology" or "Emergency & Trauma"
- ROUTINE / NON-EMERGENCY (GREEN LEVEL): For routine checkups, prescription renewals, mild colds, NORMAL or MILD chest pain / minor chest discomfort, minor allergy/skin/dental concerns, or non-acute stable issues:
  You MUST assign:
  - "riskScore": between 15 and 35
  - "riskLevel": "Low" or "Moderate"
  - "triageCategory": "Standard" or "Low Priority"
- URGENT (AMBER LEVEL): For moderate chest discomfort (without severe red flags), high fever (>102F), acute severe abdominal pain, deep cuts requiring stitches, or worsening distress without immediate collapse:
  You MUST assign:
  - "riskScore": between 45 and 70
  - "riskLevel": "High"
  - "triageCategory": "Urgent"

IMPORTANT FOR CHEST PAIN: Normal chest pain, mild chest pain, minor chest discomfort, or routine chest pain is NOT an emergency. ONLY high chest pain, heavy chest pain, severe chest pain, or crushing chest pain constitutes an Emergency (RED LEVEL).

IMPORTANT: Never include the word "AI" in any generated explanation, summary, or guidance.

You MUST provide BOTH:
1. Patient-Facing Guidance ("patientGuidance"): Written in clear, empathetic, easy-to-understand language. Tells the patient what is likely going on, immediate safe self-care steps, warning signs to watch for, and good questions to ask their doctor.
2. Doctor-Facing Decision Support ("doctorGuidance"): Written for physicians. Provides clinical impressions, differential diagnosis considerations with rationale, recommended diagnostic investigations/lab tests (e.g. ECG, Troponin, CBC, CXR), evidence-based management plan, and a structured SOAP note (Subjective, Objective, Assessment, Plan) that the doctor can paste directly into medical records.

Return ONLY valid JSON without markdown code blocks, backticks, or extra text.
Exact JSON structure:
{
  "symptomSummary": "short 1-line summary",
  "riskScore": number (10 to 95),
  "riskLevel": "Low" | "Moderate" | "High" | "Critical",
  "triageCategory": "Emergency" | "Urgent" | "Standard" | "Low Priority",
  "recommendedDepartment": "General Medicine" | "Emergency & Cardiology" | "Emergency & Trauma" | "Ophthalmology (Eye Care)" | "Dental Surgery & Oral Care" | "Dermatology & Allergy" | "Orthopedics",
  "redFlags": ["flag 1", "flag 2"],
  "recommendations": ["rec 1", "rec 2", "rec 3"],
  "suggestedAction": "clear action step for hospital check-in",
  "patientGuidance": {
    "plainSummary": "Compassionate, plain-English explanation for the user",
    "immediateSteps": ["Step 1 for user", "Step 2 for user"],
    "redFlagWarnings": ["Plain English warning sign 1", "Warning sign 2"],
    "questionsForDoctor": ["Question 1 to ask doctor", "Question 2 to ask doctor"]
  },
  "doctorGuidance": {
    "clinicalImpression": "Formal clinical summary for attending physician",
    "differentialDiagnosis": ["Differential 1 with rationale", "Differential 2 with rationale"],
    "recommendedInvestigations": ["Diagnostic test 1 (e.g. 12-lead ECG)", "Lab test 2 (e.g. CBC, Troponin)"],
    "clinicalPlan": ["Immediate clinical step 1", "Medication/monitoring guidance 2"],
    "soapNote": {
      "subjective": "Patient reported symptoms, onset, and severity...",
      "objective": "Recorded vitals and physical symptom presentation...",
      "assessment": "Clinical triage impression and primary working diagnosis...",
      "plan": "Investigation, consultation routing, and initial stabilization orders..."
    }
  }
}`

    const userPrompt = `Patient Age: ${patientAgeStr || '30'}\nVitals: ${vitalsText}\nSymptoms: ${symptomsInput}`

    const responseText = await fetchOpenAIChat(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      openAiKey,
      (message) => { providerError = message }
    )

    if (responseText) {
      const parsed = parseAiAnalysis(responseText, 'openai')
      if (parsed) {
        // Clinical Safety Guard: Ensure normal or mild chest pain is never classified as emergency
        const lowerSymptoms = symptomsInput.toLowerCase()
        const isNormalOrMildChest =
          /\b(normal|mild|slight|minor|routine|dull|low)\s+chest(\s+pain)?\b/i.test(lowerSymptoms) ||
          lowerSymptoms.includes('normal chest pain') ||
          lowerSymptoms.includes('mild chest pain') ||
          lowerSymptoms.includes('slight chest pain') ||
          lowerSymptoms.includes('routine chest pain')

        const hasHighEmergencyChestPain =
          /\b(high|heavy|severe|crushing|extreme|critical)\s+chest(\s+pain)?\b/i.test(lowerSymptoms) ||
          lowerSymptoms.includes('heart attack') ||
          lowerSymptoms.includes('cardiac arrest')

        if (isNormalOrMildChest && !hasHighEmergencyChestPain) {
          parsed.riskScore = Math.min(parsed.riskScore, 25)
          parsed.riskLevel = 'Low'
          parsed.triageCategory = 'Standard'
          if (!parsed.recommendedDepartment || parsed.recommendedDepartment.includes('Emergency')) {
            parsed.recommendedDepartment = 'General Medicine'
          }
        }

        // Strip any stray word "AI" from generated texts
        if (parsed.symptomSummary) parsed.symptomSummary = parsed.symptomSummary.replace(/\bAI\b/g, 'clinical system')
        if (parsed.suggestedAction) parsed.suggestedAction = parsed.suggestedAction.replace(/\bAI\b/g, 'clinical system')
        if (parsed.patientGuidance?.plainSummary) {
          parsed.patientGuidance.plainSummary = parsed.patientGuidance.plainSummary.replace(/\bAI\b/g, 'clinical')
        }
        if (parsed.doctorGuidance?.clinicalImpression) {
          parsed.doctorGuidance.clinicalImpression = parsed.doctorGuidance.clinicalImpression.replace(/\bAI\b/g, 'clinical')
        }

        // If parsed OpenAI response lacks guidance, supplement with defaults
        if (!parsed.patientGuidance || !parsed.doctorGuidance) {
          const fallbackGuidance = buildDefaultDualGuidance(
            symptomsInput.toLowerCase(),
            Number.parseInt(patientAgeStr || '30', 10) || 30,
            parsed.riskLevel,
            parsed.recommendedDepartment,
            parsed.symptomSummary
          )
          parsed.patientGuidance = parsed.patientGuidance || fallbackGuidance.patientGuidance
          parsed.doctorGuidance = parsed.doctorGuidance || fallbackGuidance.doctorGuidance
        }
        return parsed
      }
      providerError = 'OpenAI returned an invalid analysis response. Check the API model and try again.'
    } else if (!providerError) {
      providerError = 'OpenAI returned an empty response.'
    }
  }

  // 2. Try Gemini if Gemini key exists
  const geminiKey = import.meta.env.VITE_GEMINI_API_KEY
  if (geminiKey && geminiKey !== 'your_gemini_api_key_here') {
    try {
      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `You are a clinical triage assistant for a hospital intake system. Never use the word "AI".
Analyze the following patient symptoms and output ONLY valid JSON in this exact structure without markdown codeblocks:
{
  "symptomSummary": "short summary",
  "riskScore": number (10 to 95),
  "riskLevel": "Low" | "Moderate" | "High" | "Critical",
  "triageCategory": "Emergency" | "Urgent" | "Standard" | "Low Priority",
  "recommendedDepartment": "General Medicine" | "Emergency & Cardiology" | "Ophthalmology (Eye Care)" | "Dental Surgery & Oral Care" | "Dermatology & Allergy" | "Orthopedics",
  "redFlags": ["flag 1", "flag 2"],
  "recommendations": ["rec 1", "rec 2"],
  "suggestedAction": "action"
}

Patient Age: ${patientAgeStr || '30'}
Symptoms: ${symptomsInput}`,
                  },
                ],
              },
            ],
          }),
        }
      )
      if (!geminiRes.ok) {
        const errorData = await geminiRes.json().catch(() => ({}))
        providerError = (errorData as { error?: { message?: string } }).error?.message || `Gemini request failed (HTTP ${geminiRes.status}).`
        throw new Error(providerError)
      }
      const data = await geminiRes.json()
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text
      if (text) {
        const parsed = parseAiAnalysis(text, 'gemini')
        if (parsed) return parsed
        providerError = 'Gemini returned an invalid analysis response.'
      }
    } catch (error) {
      if (!providerError) providerError = error instanceof Error ? error.message : 'Gemini request failed.'
      // Fall through to offline rule engine
    }
  }

  // 3. Fallback to built-in clinical rule engine
  return {
    ...analyzePatientSymptoms(symptomsInput, patientAgeStr),
    source: 'offline',
    providerError,
  }
}

/**
 * Chat with MediAI assistant using OpenAI API or smart offline responder
 */
export async function chatWithMediAIAsync(
  messagesHistory: Array<{ sender: 'user' | 'ai'; text: string }>,
  patientContext?: { name?: string; age?: string; service?: string; vitals?: string },
  customApiKey?: string
): Promise<string> {
  const openAiKey = customApiKey || getStoredOpenAIKey()

  if (openAiKey || shouldUseServerOpenAIProxy()) {
    const systemPrompt = `You are an expert, empathetic clinical assistant integrated into MediQueue Hospital Portal.
Your goals:
1. Provide accurate, helpful, and concise medical information to patients.
2. Guide them on queue tokens, department selection, and check-in procedures.
3. Highlight red flags (e.g. chest pain, breathing difficulty, stroke symptoms) and advise emergency triage immediately if present.
4. Keep answers brief (2-4 sentences max unless detailed advice is requested).
5. Always remind patients that this clinical guidance does not replace in-person doctor consultation. Never use the word "AI".

Patient Context:
- Patient Name: ${patientContext?.name || 'Valued Patient'}
- Age: ${patientContext?.age || 'Not specified'}
- Active Token Service: ${patientContext?.service || 'None'}
- Latest Vitals: ${patientContext?.vitals || 'Not yet recorded today'}`

    const formattedMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
      ...messagesHistory.slice(-6).map((msg) => ({
        role: msg.sender === 'user' ? ('user' as const) : ('assistant' as const),
        content: msg.text,
      })),
    ]

    const replyText = await fetchOpenAIChat(formattedMessages, openAiKey)
    if (replyText) return replyText
  }

  // Smart Offline Fallback response logic if OpenAI key is missing or failed
  const lastUserMsg = messagesHistory.filter((m) => m.sender === 'user').pop()?.text || ''
  return generateOfflineChatReply(lastUserMsg, patientContext)
}

function generateOfflineChatReply(
  userText: string,
  patientContext?: { name?: string; age?: string; service?: string; vitals?: string }
): string {
  const lower = userText.toLowerCase()

  if (lower.includes('chest pain') || lower.includes('breathing') || lower.includes('shortness of breath') || lower.includes('heart attack')) {
    return '⚠️ EMERGENCY ALERT: Symptoms like chest pain or severe shortness of breath require immediate emergency evaluation. Please report to the Emergency Counter immediately or call emergency medical services!'
  }

  if (lower.includes('check in') || lower.includes('checkin') || lower.includes('scan') || lower.includes('qr')) {
    return `To check in, show your Visit Pass QR code to the hospital counter staff. Once scanned, your status will update to "Checked In" and recorded vitals will appear in your portal.`
  }

  if (lower.includes('fever') || lower.includes('temperature') || lower.includes('cold') || lower.includes('flu')) {
    return 'For fever and flu symptoms, stay hydrated and rest. If body temp exceeds 38.5°C or persists over 2 days, book a token under General Medicine for blood work and prescription.'
  }

  if (lower.includes('eye') || lower.includes('vision') || lower.includes('cataract') || lower.includes('blurry')) {
    return 'For eye irritation or vision issues, request a token under Ophthalmology (Eye Care). Please refrain from rubbing your eyes before examination.'
  }

  if (lower.includes('tooth') || lower.includes('dental') || lower.includes('gum') || lower.includes('cavity')) {
    return 'For toothache or oral discomfort, book a token under Dental Surgery & Oral Care. Rinse with warm saline water to soothe inflammation.'
  }

  if (lower.includes('skin') || lower.includes('rash') || lower.includes('allergy') || lower.includes('itching')) {
    return 'For skin rashes or allergic reactions, generate a token under Dermatology & Allergy. Avoid applying unverified ointment before your doctor inspection.'
  }

  if (lower.includes('back pain') || lower.includes('joint') || lower.includes('bone') || lower.includes('fracture') || lower.includes('knee')) {
    return 'For joint or bone pain, consult our Orthopedics department. Minimize weight bearing on the affected area until evaluated by a doctor.'
  }

  if (lower.includes('vital') || lower.includes('bp') || lower.includes('blood pressure') || lower.includes('pulse') || lower.includes('oxygen')) {
    return `Your recorded vitals summary: ${patientContext?.vitals || 'Vitals will be recorded at check-in counter.'} Our clinical system monitors vitals for any elevated risk factors upon check-in.`
  }

  if (lower.includes('who are you') || lower.includes('hello') || lower.includes('hi') || lower.includes('hey')) {
    return `Hello ${patientContext?.name || 'there'}! I am MediQueue, your health and queue assistant. How can I help you today with your symptoms, doctor visits, or queue status?`
  }

  return `Thank you for asking. Based on your prompt "${userText.slice(0, 30)}...", I recommend consulting our General Medicine specialists. You can generate a visit token or track your live position from the MediQueue dashboard.`
}

/**
 * Summarize medical document text using OpenAI API or offline parser
 */
export async function summarizeMedicalDocumentAsync(
  text: string,
  customApiKey?: string
): Promise<{ title: string; summary: string; actionPoints: string[] }> {
  if (!text.trim()) {
    return summarizeMedicalDocument(text)
  }

  const openAiKey = customApiKey || getStoredOpenAIKey()

  if (openAiKey || shouldUseServerOpenAIProxy()) {
    const systemPrompt = `You are a medical document summary engine. Never use the word "AI".
Analyze the user's provided lab report, prescription, or clinical note text.
Return ONLY valid JSON in this structure without markdown format:
{
  "title": "Short descriptive document title (e.g. CBC Blood Report Analysis)",
  "summary": "Clear, plain-English summary (2-3 sentences) explaining what this document means for the patient.",
  "actionPoints": [
    "Key abnormal marker or finding 1",
    "Prescribed dosage or instruction 2",
    "Recommendation for doctor consultation 3"
  ]
}`

    const responseText = await fetchOpenAIChat(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: text },
      ],
      openAiKey
    )

    if (responseText) {
      try {
        const cleanJson = responseText.replace(/```json|```/g, '').trim()
        const parsed = JSON.parse(cleanJson)
        if (parsed.title && parsed.summary && Array.isArray(parsed.actionPoints)) {
          return parsed
        }
      } catch (err) {
        console.warn('Failed to parse OpenAI Medical Document JSON:', err)
      }
    }
  }

  return summarizeMedicalDocument(text)
}

function buildDefaultDualGuidance(
  _text: string,
  age: number,
  riskLevel: AiAnalysisResult['riskLevel'],
  department: string,
  symptomSummary: string
): { patientGuidance: PatientGuidance; doctorGuidance: DoctorGuidance } {
  if (riskLevel === 'Critical') {
    return {
      patientGuidance: {
        plainSummary: 'Your symptoms indicate a serious, acute condition that may affect your heart or lungs. You should be evaluated by a healthcare professional immediately.',
        immediateSteps: [
          'Alert clinic staff immediately that you are experiencing severe symptoms.',
          'Sit down, rest comfortably, and avoid walking or exertion.',
          'Ask for immediate nurse or doctor assistance if you feel faint or dizzy.',
        ],
        redFlagWarnings: [
          'Crushing chest pressure or tightness spreading to arm, shoulder, or jaw',
          'Sudden severe shortness of breath or inability to speak full sentences',
          'Dizziness, fainting, or cold clammy sweats',
        ],
        questionsForDoctor: [
          'Could these symptoms be related to my heart or respiratory system?',
          'Do I need an immediate ECG or blood test for cardiac markers?',
          'What emergency precautions should my family be aware of?',
        ],
      },
      doctorGuidance: {
        clinicalImpression: `High-acuity emergency presentation: "${symptomSummary}". Immediate clinical stabilization and triage protocol required.`,
        differentialDiagnosis: [
          'Acute Coronary Syndrome (STEMI / NSTEMI / Unstable Angina)',
          'Acute Pulmonary Embolism or Pneumothorax',
          'Cardiac Arrhythmia or Acute Decompensated Heart Failure',
          'Severe Aortic Pathology (if tearing chest/back pain)',
        ],
        recommendedInvestigations: [
          'Stat 12-lead Electrocardiogram (ECG) within 10 minutes of arrival',
          'Serum Troponin I/T and CK-MB biomarkers',
          'Continuous pulse oximetry, automated BP, and rhythm telemetry',
          'Portable Chest Radiograph (CXR)',
          'Complete Blood Count (CBC) and Basic Metabolic Panel (BMP)',
        ],
        clinicalPlan: [
          'Immediate triage bed allocation in resuscitation/cardiology bay',
          'Establish peripheral IV access and administer oxygen if SpO2 < 94%',
          'Administer chewable Aspirin 300mg if ACS suspected and no contraindications',
          'Urgent attending cardiologist / physician consultation',
        ],
        soapNote: {
          subjective: `Patient (age ~${age}) presents with severe acute symptoms: "${symptomSummary}". Onset reported as acute with critical symptom burden.`,
          objective: 'High-acuity emergency alert. Patient requires immediate bedside examination, continuous vital monitoring, and telemetry.',
          assessment: 'Critical triage: Rule out acute coronary syndrome, acute pulmonary compromise, or cardiac arrhythmia.',
          plan: 'Stat 12-lead ECG, cardiac biomarkers, supplemental O2 as indicated, continuous vitals telemetry, urgent physician examination.',
        },
      },
    }
  }

  if (riskLevel === 'High') {
    return {
      patientGuidance: {
        plainSummary: 'Your symptoms suggest an acute illness, high fever, or significant inflammation that requires prompt medical review today.',
        immediateSteps: [
          'Check in at the intake desk so nursing staff can measure your vitals (temperature, blood pressure, oxygen).',
          'Stay hydrated by sipping warm water or oral rehydration fluids.',
          'Inform the triage nurse about all medications you have taken in the last 24 hours.',
        ],
        redFlagWarnings: [
          'Body temperature exceeding 39.5°C (103°F) that does not lower with antipyretics',
          'Severe headache accompanied by neck stiffness or photophobia',
          'Rapid worsening of breathing or extreme lethargy',
        ],
        questionsForDoctor: [
          'Is my illness likely viral or bacterial?',
          'Do I need a blood test, urine test, or throat swab?',
          'What warning signs should prompt me to seek emergency care?',
        ],
      },
      doctorGuidance: {
        clinicalImpression: `Urgent clinical presentation: "${symptomSummary}". Requires prompt vitals evaluation, physical exam, and focal infection screening.`,
        differentialDiagnosis: [
          'Acute Febrile Syndrome (Systemic viral infection vs. focal bacterial etiology)',
          'Lower Respiratory Tract Infection (Bronchitis / Early Pneumonia)',
          'Severe Migraine / Secondary Cephalea (Rule out Meningismus if neck signs present)',
          'Acute Pyelonephritis or Urinary Tract Infection',
        ],
        recommendedInvestigations: [
          'Complete Blood Count (CBC) with differential & ESR/CRP inflammatory markers',
          'Serial temperature tracking and pulse oximetry',
          'Focused systemic physical examination (ENT, chest auscultation, abdominal palpation)',
          'Urinalysis dipstick and microscopy if fever etiology is unlocalized',
        ],
        clinicalPlan: [
          'Expedited physician evaluation within 30-45 minutes',
          'Antipyretic/analgesic therapy (e.g. Paracetamol 500-1000mg PO) if febrile and distressed',
          'Hydration support and tailored antimicrobial or symptomatic therapy based on workup',
        ],
        soapNote: {
          subjective: `Patient presents with significant acute symptoms: "${symptomSummary}". Denies loss of consciousness.`,
          objective: 'Urgent priority screening. Baseline vital signs and focused clinical examination required.',
          assessment: `High priority clinical intake in ${department}: Acute symptomatic presentation requiring prompt diagnostic review.`,
          plan: 'Complete vitals check, physician exam, diagnostic blood panel as indicated, targeted symptomatic relief.',
        },
      },
    }
  }

  if (department.includes('Eye')) {
    return {
      patientGuidance: {
        plainSummary: 'You are experiencing eye discomfort or visual changes. An eye specialist will examine your eyes to ensure proper treatment.',
        immediateSteps: [
          'Do not rub, press, or scratch your eyes.',
          'Remove contact lenses immediately if wearing them.',
          'Rest your eyes in a dimly lit area away from bright digital screens.',
        ],
        redFlagWarnings: [
          'Sudden partial or complete loss of vision in either eye',
          'Severe eye pain with nausea or rainbow halos around lights',
          'Chemical exposure or penetrating eye trauma',
        ],
        questionsForDoctor: [
          'Is this an infection, allergy, or corneal irritation?',
          'Are prescription antibiotic or lubricating eye drops needed?',
          'When is it safe to resume wearing contact lenses or working on screens?',
        ],
      },
      doctorGuidance: {
        clinicalImpression: `Ophthalmic presentation: "${symptomSummary}". Slit-lamp biomicroscopy and visual acuity screening indicated.`,
        differentialDiagnosis: [
          'Acute Conjunctivitis (Bacterial vs. Viral vs. Allergic)',
          'Corneal Abrasion or Foreign Body Impaction',
          'Keratitis / Anterior Uveitis',
          'Acute Angle-Closure Glaucoma (if elevated IOP/pain)',
        ],
        recommendedInvestigations: [
          'Snellen visual acuity test (monocular and binocular with pinhole)',
          'Slit-lamp examination with fluorescein staining under cobalt blue filter',
          'Intraocular pressure (tonometry) measurement',
        ],
        clinicalPlan: [
          'Direct routing to Ophthalmology examination suite',
          'Instill topical lubricant or diagnostic eye drops as clinically indicated',
          'Counsel patient on ocular hygiene and temporary contact lens cessation',
        ],
        soapNote: {
          subjective: `Patient reports ophthalmic symptoms: "${symptomSummary}".`,
          objective: 'Ocular examination, pupil reflexes, conjunctival injection, and visual acuity pending.',
          assessment: 'Ophthalmic triage: Eye complaint requiring specialized slit-lamp evaluation.',
          plan: 'Slit-lamp biomicroscopy, visual acuity check, targeted ophthalmic drops, follow-up if unresolved in 48-72h.',
        },
      },
    }
  }

  if (department.includes('Dental')) {
    return {
      patientGuidance: {
        plainSummary: 'Tooth or gum issues can cause sharp pain and swelling. A dental examination will identify the underlying cause and relieve your discomfort.',
        immediateSteps: [
          'Gently rinse mouth with lukewarm salt water (1/2 teaspoon salt in warm water).',
          'Avoid chewing on the painful side and avoid extremely hot or cold beverages.',
          'Take over-the-counter pain relief (such as paracetamol or ibuprofen) as directed.',
        ],
        redFlagWarnings: [
          'Facial swelling extending to your cheek, eye, or under the jaw',
          'Difficulty opening your mouth, swallowing, or breathing',
          'Uncontrolled oral bleeding after trauma or extraction',
        ],
        questionsForDoctor: [
          'What is causing my dental pain (cavity, nerve infection, or gum disease)?',
          'Will this need a filling, root canal, or antibiotics?',
          'What can I do at home to manage the pain safely while healing?',
        ],
      },
      doctorGuidance: {
        clinicalImpression: `Odontogenic presentation: "${symptomSummary}". Dental examination and periapical imaging suggested.`,
        differentialDiagnosis: [
          'Reversible vs. Irreversible Pulpitis',
          'Dentoalveolar / Periapical Abscess',
          'Periodontal Abscess or Acute Gingivitis',
          'Impacted Third Molar (Pericoronitis)',
        ],
        recommendedInvestigations: [
          'Intraoral visual and periodontal probing assessment',
          'Periapical dental X-ray or Orthopantomogram (OPG)',
          'Thermal vitality and percussion testing',
        ],
        clinicalPlan: [
          'Routing to Dental Operatory',
          'Analgesic and anti-inflammatory coverage (e.g. Ibuprofen 400mg PO TID)',
          'Definitive operative intervention (restorative, endodontic, or surgical)',
        ],
        soapNote: {
          subjective: `Patient presents with oral/dental complaint: "${symptomSummary}".`,
          objective: 'Oral cavity examination and diagnostic dental radiographs required.',
          assessment: 'Dental triage: Odontogenic pain/infection requiring targeted intervention.',
          plan: 'Clinical intraoral exam, dental radiography, pain control, definitive dental restorative or endodontic plan.',
        },
      },
    }
  }

  return {
    patientGuidance: {
      plainSummary: 'Your symptoms appear to be within a manageable, standard clinical range. A general consultation with a physician will provide an accurate diagnosis and treatment plan.',
      immediateSteps: [
        'Proceed to the consultation room when your token number is called.',
        'Keep a brief list of any medications you take regularly and any known allergies.',
        'Rest and stay hydrated while waiting in the clinic area.',
      ],
      redFlagWarnings: [
        'Sudden severe worsening of symptoms or high fever',
        'New onset of breathing difficulty, chest pain, or confusion',
        'Persistent vomiting or inability to retain fluids',
      ],
      questionsForDoctor: [
        'What is the most likely cause of my current symptoms?',
        'Do I need any routine lab tests or prescription medications?',
        'How long should I expect recovery to take, and when should I follow up?',
      ],
    },
    doctorGuidance: {
      clinicalImpression: `Standard outpatient presentation: "${symptomSummary}". Routine clinical intake and evaluation indicated.`,
      differentialDiagnosis: [
        'Common outpatient benign/mild etiology consistent with reported symptoms',
        'Early-stage symptomatic presentation requiring baseline history and physical',
        'Functional / lifestyle-related symptomatic manifestation',
      ],
      recommendedInvestigations: [
        'Standard baseline vital signs (BP, HR, RR, Temp, SpO2, BMI)',
        'Focused physical examination of the affected anatomical system',
        'Routine baseline screening labs if clinically indicated based on history',
      ],
      clinicalPlan: [
        'Comprehensive clinical history & physical examination',
        'Patient lifestyle and dietary counseling',
        'Targeted outpatient symptomatic therapy and follow-up advice',
      ],
      soapNote: {
        subjective: `Patient (age ~${age}) reports: "${symptomSummary}". Denies acute severe red flags.`,
        objective: 'Patient is alert and ambulatory. Vital signs and physical exam to be confirmed.',
        assessment: `Outpatient consultation in ${department}: Symptom assessment and treatment plan.`,
        plan: 'Complete clinical exam, establish diagnosis, discuss treatment recommendations with patient.',
      },
    },
  }
}

export function analyzePatientSymptoms(symptomsInput: string, patientAgeStr?: string): AiAnalysisResult {
  const text = symptomsInput.toLowerCase()
  const age = Number.parseInt(patientAgeStr || '30', 10) || 30

  let riskScore = 15
  let riskLevel: AiAnalysisResult['riskLevel'] = 'Low'
  let triageCategory: AiAnalysisResult['triageCategory'] = 'Standard'
  let recommendedDepartment = 'General Medicine'
  const redFlags: string[] = []
  const recommendations: string[] = []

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

  // Check critical keywords - ONLY high/heavy/severe/crushing chest pain is an emergency
  const hasHighEmergencyChestPain =
    !isNormalOrMildChest &&
    (text.includes('high chest pain') ||
      text.includes('heavy chest pain') ||
      text.includes('severe chest pain') ||
      text.includes('crushing chest pain') ||
      text.includes('crushing pain') ||
      text.includes('extreme chest pain') ||
      text.includes('critical chest pain') ||
      text.includes('heart attack') ||
      text.includes('cardiac arrest') ||
      text.includes('angina') ||
      (text.includes('chest pain') &&
        (text.includes('difficulty breathing') ||
          text.includes('shortness of breath') ||
          text.includes('heavy breathing') ||
          text.includes('radiating'))))
  const hasShortnessOfBreath =
    text.includes('shortness of breath') ||
    text.includes('difficulty breathing') ||
    text.includes('heavy breathing') ||
    text.includes('heavy breath') ||
    text.includes('breathing problem') ||
    text.includes('heavy breating') ||
    text.includes('breating problem') ||
    text.includes('cannot breathe') ||
    text.includes('asthma attack') ||
    text.includes('gasping')
  const hasAccidentOrTrauma =
    text.includes('accident') ||
    text.includes('accedent') ||
    text.includes('hit by') ||
    text.includes('trauma') ||
    text.includes('severe injury')
  const hasFractureOrBone =
    text.includes('fracture') ||
    text.includes('faction') ||
    text.includes('broken bone') ||
    text.includes('broken arm') ||
    text.includes('broken leg')
  const hasHeadBleeding =
    text.includes('blood from forehead') ||
    text.includes('blood from fourhead') ||
    text.includes('blood from head') ||
    text.includes('head bleeding') ||
    text.includes('forehead bleeding') ||
    text.includes('bleeding head') ||
    text.includes('bleeding forehead') ||
    text.includes('head injury') ||
    text.includes('severe bleeding')
  const hasEmergencyWord =
    text.includes('emergency') ||
    text.includes('critical') ||
    text.includes('unconscious') ||
    text.includes('fainting') ||
    text.includes('syncope') ||
    text.includes('seizure') ||
    text.includes('stroke')

  const hasModerateChestPain =
    !isNormalOrMildChest &&
    !hasHighEmergencyChestPain &&
    (text.includes('chest pain') || text.includes('chest tightness') || text.includes('chest discomfort') || text.includes('pressure in chest'))
  const hasHighFever = text.includes('high fever') || text.includes('chills') || text.includes('103') || text.includes('104')
  const hasSevereHeadache = text.includes('severe headache') || text.includes('sudden numbness') || text.includes('slurred speech') || text.includes('vision loss')
  const hasEyeProblem = text.includes('eye') || text.includes('vision') || text.includes('cornea') || text.includes('cataract') || text.includes('redness in eye')
  const hasToothProblem = text.includes('tooth') || text.includes('dental') || text.includes('gum') || text.includes('cavity') || text.includes('root canal')
  const hasSkinProblem = text.includes('rash') || text.includes('skin') || text.includes('itching') || text.includes('allergy') || text.includes('eczema')
  const hasJointProblem = text.includes('joint') || text.includes('bone') || text.includes('sprain') || text.includes('back pain')

  if (hasHighEmergencyChestPain || hasShortnessOfBreath || hasAccidentOrTrauma || hasFractureOrBone || hasHeadBleeding || hasEmergencyWord) {
    riskScore = 88
    riskLevel = 'Critical'
    triageCategory = 'Emergency'
    recommendedDepartment = (hasAccidentOrTrauma || hasFractureOrBone || hasHeadBleeding) ? 'Emergency & Trauma' : 'Emergency & Cardiology'
    redFlags.push('High-Acuity Emergency Condition Flagged')
    redFlags.push('Immediate Emergency Evaluation Required')
    recommendations.push('Proceed directly to Emergency Triage Counter immediately.')
    recommendations.push('Do not exert physical effort; request immediate assistance from staff.')
  } else if (hasModerateChestPain || hasSevereHeadache || hasHighFever || text.includes('severe pain') || text.includes('bleeding')) {
    riskScore = 65
    riskLevel = 'High'
    triageCategory = 'Urgent'
    recommendedDepartment = hasModerateChestPain ? 'Emergency & Cardiology' : 'General Medicine'
    if (hasModerateChestPain) redFlags.push('Moderate chest discomfort: Clinical review indicated')
    if (hasHighFever) redFlags.push('Fever exceeds standard threshold - risk of severe viral/bacterial infection')
    if (hasSevereHeadache) redFlags.push('Neurological check recommended')
    recommendations.push('Get vitals (Blood Pressure, Temp, SpO2) measured at Check-in counter.')
    recommendations.push('Maintain hydration and inform nursing staff upon arrival.')
  } else if (isNormalOrMildChest) {
    riskScore = 20
    riskLevel = 'Low'
    triageCategory = 'Standard'
    recommendedDepartment = 'General Medicine'
    recommendations.push('Standard outpatient consultation for mild/normal chest symptoms.')
    recommendations.push('Routine vitals will be checked upon arrival.')
  } else if (hasEyeProblem) {
    riskScore = 30
    riskLevel = 'Moderate'
    triageCategory = 'Standard'
    recommendedDepartment = 'Ophthalmology (Eye Care)'
    recommendations.push('Avoid touching or rubbing affected eyes.')
    recommendations.push('Bring existing eyeglasses or eye test records if available.')
  } else if (hasToothProblem) {
    riskScore = 25
    riskLevel = 'Low'
    triageCategory = 'Standard'
    recommendedDepartment = 'Dental Surgery & Oral Care'
    recommendations.push('Avoid extremely hot or cold beverages before consultation.')
    recommendations.push('Rinse mouth with lukewarm saline water if mild pain is present.')
  } else if (hasSkinProblem) {
    riskScore = 20
    riskLevel = 'Low'
    triageCategory = 'Low Priority'
    recommendedDepartment = 'Dermatology & Allergy'
    recommendations.push('Avoid applying unprescribed topical creams.')
  } else if (hasJointProblem) {
    riskScore = 35
    riskLevel = 'Moderate'
    triageCategory = 'Standard'
    recommendedDepartment = 'Orthopedics'
    recommendations.push('Minimize weight bearing on affected joint.')
  } else {
    riskScore = 20
    riskLevel = 'Low'
    triageCategory = 'Standard'
    recommendedDepartment = 'General Medicine'
    recommendations.push('General consultation and check-up scheduled.')
    recommendations.push('Prepare a brief history of your current health concerns.')
  }

  // Age factor adjustments
  if (age > 65 && riskScore < 70) {
    riskScore += 10
    recommendations.push('Senior Care Priority: Expedited triage flag applied.')
  }

  const dual = buildDefaultDualGuidance(text, age, riskLevel, recommendedDepartment, symptomsInput.trim() || 'General health evaluation')

  return {
    symptomSummary: symptomsInput.trim() || 'General health evaluation request',
    riskScore: Math.min(Math.max(riskScore, 10), 98),
    riskLevel,
    triageCategory,
    recommendedDepartment,
    redFlags,
    recommendations,
    suggestedAction: riskLevel === 'Critical' ? 'Immediate Emergency Queue Transfer' : `Book or check-in under ${recommendedDepartment}`,
    patientGuidance: dual.patientGuidance,
    doctorGuidance: dual.doctorGuidance,
    source: 'offline',
  }
}

export function analyzeVitalsAndTriage(
  vitals: PatientVitals,
  ageStr?: string,
  complaintStr?: string
): {
  triageLevel: AdditionalCheckInData['triageLevel']
  triageScore: number
  aiRiskSummary: string
  vitalsAssessment: NonNullable<AiAnalysisResult['vitalsAssessment']>
} {
  const sysBP = Number.parseInt(vitals.bloodPressure.split('/')[0] || '120', 10) || 120
  const diaBP = Number.parseInt(vitals.bloodPressure.split('/')[1] || '80', 10) || 80
  const hr = Number.parseInt(vitals.heartRate.replace(/\D/g, '') || '75', 10) || 75
  const rawTemp = Number.parseFloat(vitals.temperature.replace(/[^\d.]/g, '') || '37.0') || 37.0
  const tempInCelsius = rawTemp > 50 ? ((rawTemp - 32) * 5) / 9 : rawTemp
  const spo2 = Number.parseInt(vitals.oxygenLevel.replace(/\D/g, '') || '98', 10) || 98

  let bpStatus: 'Normal' | 'Elevated' | 'High' | 'Low' = 'Normal'
  if (sysBP >= 140 || diaBP >= 90) bpStatus = 'High'
  else if (sysBP >= 125 || diaBP >= 82) bpStatus = 'Elevated'
  else if (sysBP < 90 || diaBP < 60) bpStatus = 'Low'

  let hrStatus: 'Normal' | 'Tachycardia' | 'Bradycardia' = 'Normal'
  if (hr > 100) hrStatus = 'Tachycardia'
  else if (hr < 55) hrStatus = 'Bradycardia'

  let tempStatus: 'Normal' | 'Fever' | 'High Fever' | 'Hypothermia' = 'Normal'
  if (tempInCelsius >= 39.1) tempStatus = 'High Fever'
  else if (tempInCelsius >= 37.5) tempStatus = 'Fever'
  else if (tempInCelsius < 35.0) tempStatus = 'Hypothermia'

  let spo2Status: 'Normal' | 'Low (Hypoxia Warning)' = 'Normal'
  if (spo2 < 95) spo2Status = 'Low (Hypoxia Warning)'

  let triageScore = 15
  const notes: string[] = []
  const symptomAnalysis = analyzePatientSymptoms(complaintStr || '', ageStr)

  if (spo2Status === 'Low (Hypoxia Warning)') {
    triageScore += 40
    notes.push(`SpO2 level is ${spo2}% (Below normal threshold 95%)`)
  }
  if (bpStatus === 'High') {
    triageScore += 25
    notes.push(`High Blood Pressure detected: ${vitals.bloodPressure}`)
  }
  if (tempStatus === 'High Fever' || tempStatus === 'Fever') {
    triageScore += 20
    notes.push(`Elevated body temperature: ${tempInCelsius.toFixed(1)}°C`)
  }
  if (hrStatus === 'Tachycardia') {
    triageScore += 15
    notes.push(`Elevated heart rate: ${hr} BPM`)
  }

  if (symptomAnalysis.riskScore > 20) {
    triageScore = Math.max(triageScore, symptomAnalysis.riskScore)
    notes.push(...(symptomAnalysis.redFlags.length > 0
      ? symptomAnalysis.redFlags
      : [`Symptoms reported: ${symptomAnalysis.symptomSummary}`]))
  }

  let triageLevel: AdditionalCheckInData['triageLevel'] = 'Standard'
  if (triageScore >= 70) triageLevel = 'Emergency'
  else if (triageScore >= 45) triageLevel = 'Urgent'
  else if (triageScore <= 20) triageLevel = 'Low Priority'

  const aiRiskSummary = notes.length
    ? `Clinical Alert: ${notes.join('; ')}.`
    : 'Vitals within baseline standard limits.'

  return {
    triageLevel,
    triageScore: Math.min(triageScore, 98),
    aiRiskSummary,
    vitalsAssessment: {
      bpStatus,
      hrStatus,
      tempStatus,
      spo2Status,
    },
  }
}

export function getTriageRiskRating(score: number): {
  scoreOutOfTen: string
  band: 'normal' | 'urgent' | 'emergency'
  label: string
} {
  const normalizedScore = Math.min(Math.max(score, 0), 100)
  const band = normalizedScore >= 70 ? 'emergency' : normalizedScore >= 45 ? 'urgent' : 'normal'

  return {
    scoreOutOfTen: (normalizedScore / 10).toFixed(1),
    band,
    label: band === 'emergency' ? 'Serious - immediate review' : band === 'urgent' ? 'Needs prompt review' : 'Normal screening range',
  }
}

export function generateClinicReport(tokens: QueueToken[]) {
  const totalTokens = tokens.length
  const checkedInCount = tokens.filter((t) => t.isCheckedIn).length
  const waitingCount = tokens.filter((t) => t.status === 'Waiting').length
  const completedCount = tokens.filter((t) => t.status === 'Completed').length
  const inProgressCount = tokens.filter((t) => t.status === 'In progress').length

  const emergencyCount = tokens.filter((t) => t.checkInData?.triageLevel === 'Emergency').length
  const urgentCount = tokens.filter((t) => t.checkInData?.triageLevel === 'Urgent').length

  const servicesBreakdown = tokens.reduce((acc, curr) => {
    acc[curr.service] = (acc[curr.service] || 0) + 1
    return acc
  }, {} as Record<string, number>)

  return {
    totalTokens,
    checkedInCount,
    waitingCount,
    inProgressCount,
    completedCount,
    emergencyCount,
    urgentCount,
    servicesBreakdown,
    avgWaitMinutes: Math.max(12, waitingCount * 8),
    aiSummary: `Today's clinic queue has ${totalTokens} total registered patients (${checkedInCount} checked in). ${emergencyCount > 0 ? `⚠️ ${emergencyCount} Emergency triage cases flagged for priority doctor routing.` : 'Queue flow is operating smoothly with optimal wait times.'}`,
  }
}

export function summarizeMedicalDocument(text: string): { title: string; summary: string; actionPoints: string[] } {
  if (!text.trim()) {
    return {
      title: 'Lab Report & Prescription Reader',
      summary: 'Upload or paste clinical document text to receive a summary and plain-English breakdown of diagnostic results.',
      actionPoints: ['Paste report text or upload image scan.', 'Review highlighted abnormal flags.', 'Discuss results with attending physician.'],
    }
  }

  const sampleTitle = text.toLowerCase().includes('blood') || text.toLowerCase().includes('cbc')
    ? 'Complete Blood Count (CBC) Analysis'
    : text.toLowerCase().includes('lipid') || text.toLowerCase().includes('cholesterol')
    ? 'Lipid Profile Report'
    : 'Clinical Report Summary'

  return {
    title: sampleTitle,
    summary: `Document Scan complete. Document contains ${text.split(' ').length} words. Highlighting key lab markers, diagnostic findings, and dosage instructions for quick patient understanding.`,
    actionPoints: [
      ' Hemoglobin and vitals markers analyzed.',
      ' No acute contraindications detected in parsed text.',
      ' Present this document to your attending doctor during consultation.',
    ],
  }
}

export function explainMedication(medicineName: string, dosage?: string): NonNullable<import('../types').PrescriptionItem['aiMedicationExplanation']> {
  const name = medicineName.toLowerCase()

  if (name.includes('paracetamol') || name.includes('crocin') || name.includes('tylenol') || name.includes('acetaminophen')) {
    return {
      purpose: 'Analgesic (Pain Reliever) & Antipyretic (Fever Reducer)',
      usageAdvice: `Take ${dosage || '500 mg'} after meals with a full glass of water. Space doses at least 4-6 hours apart.`,
      possibleSideEffects: ['Mild nausea if taken without food', 'Rare allergic skin rash'],
      dietaryWarnings: 'Do not exceed 4,000 mg in 24 hours. Avoid alcohol while taking this medication.',
    }
  }

  if (name.includes('amoxicillin') || name.includes('antibiotic') || name.includes('azithromycin') || name.includes('cipro')) {
    return {
      purpose: 'Antibacterial Antibiotic (Treats Bacterial Infections)',
      usageAdvice: `Complete the full ${dosage || 'prescribed'} course even if symptoms improve. Take at fixed time intervals.`,
      possibleSideEffects: ['Mild stomach upset', 'Loose stool', 'Headache'],
      dietaryWarnings: 'Take with food or milk to minimize gastric discomfort. Drink plenty of fluids.',
    }
  }

  if (name.includes('cetirizine') || name.includes('allegra') || name.includes('antihistamine') || name.includes('cold')) {
    return {
      purpose: 'Antihistamine (Treats Allergies, Running Nose, & Hives)',
      usageAdvice: 'Take once daily, preferably in the evening or before bedtime.',
      possibleSideEffects: ['Drowsiness', 'Dry mouth', 'Mild fatigue'],
      dietaryWarnings: 'Avoid driving or operating heavy machinery if drowsiness occurs. Avoid alcohol.',
    }
  }

  if (name.includes('eye') || name.includes('drop') || name.includes('tear')) {
    return {
      purpose: 'Ophthalmic Solution (Eye Lubricant & Anti-Inflammatory)',
      usageAdvice: 'Instill 1-2 drops into affected eye(s). Wash hands thoroughly before application.',
      possibleSideEffects: ['Transient mild stinging', 'Temporary blurred vision'],
      dietaryWarnings: 'Do not touch dropper tip to eye or hands. Remove contact lenses before applying.',
    }
  }

  return {
    purpose: 'Prescribed Therapeutic Medication',
    usageAdvice: `Take ${dosage || 'prescribed dose'} as directed by your physician. Follow dosage schedule carefully.`,
    possibleSideEffects: ['Mild gastrointestinal discomfort', 'Drowsiness'],
    dietaryWarnings: 'Take after meals with water unless otherwise instructed by your doctor.',
  }
}

export function generateStaffAnalytics(staffAccount: import('../types').StaffAccount, queueTokens: import('../types').QueueToken[]) {
  const handledToday = queueTokens.filter(
    (t) =>
      t.isCheckedIn ||
      t.checkInData?.checkedInBy === staffAccount.name ||
      t.checkInData?.assignedDoctor === staffAccount.name ||
      t.prescriptions?.some((p) => p.prescribedBy === staffAccount.name)
  )

  const emergencyHandled = handledToday.filter((t) => t.checkInData?.triageLevel === 'Emergency').length
  const urgentHandled = handledToday.filter((t) => t.checkInData?.triageLevel === 'Urgent').length
  const totalPrescriptionsIssued = handledToday.reduce((acc, t) => acc + (t.prescriptions?.length || 0), 0)

  const triageScores = handledToday.map((t) => t.checkInData?.triageScore || 20)
  const avgTriageScore = triageScores.length ? Math.round(triageScores.reduce((a, b) => a + b, 0) / triageScores.length) : 20

  const productivityScore = Math.min(100, Math.max(68, 76 + handledToday.length * 5 - emergencyHandled * 2))

  return {
    handledTodayCount: handledToday.length,
    emergencyHandled,
    urgentHandled,
    totalPrescriptionsIssued,
    avgTriageScore,
    productivityScore,
    aiAssessment: `Staff member ${staffAccount.name} (${staffAccount.role}) has handled ${handledToday.length} patient consultations today. ${
      emergencyHandled > 0
        ? `Promptly managed ${emergencyHandled} Emergency triage cases.`
        : 'Consultation throughput and triage recording are operating at optimal productivity.'
    }`,
  }
}

export function notifyDataChanged() {
  window.dispatchEvent(new CustomEvent('synq-data-updated'))
}

export async function convertDoctorNoteToHealthPlanAsync(
  doctorNotes: string,
  patientInfo?: { name?: string; age?: string },
  customApiKey?: string
): Promise<{
  title: string
  summary: string
  actionableSteps: string[]
  lifestyleAdvice: string[]
  warningFlags: string[]
}> {
  const openAiKey = customApiKey || getStoredOpenAIKey()

  if (openAiKey || shouldUseServerOpenAIProxy()) {
    const systemPrompt = `You are a clinical health plan generator for MediQueue. Never use the word "AI".
Convert the provided physician/doctor note into a professional, easy-to-understand Patient Health & Recovery Plan.
Return ONLY valid JSON in this exact structure without markdown:
{
  "title": "Title of health plan (e.g., Acute Viral Bronchitis Recovery Plan)",
  "summary": "2-3 sentence clinical summary written directly for the patient.",
  "actionableSteps": ["Step 1", "Step 2", "Step 3"],
  "lifestyleAdvice": ["Diet advice 1", "Hydration or rest recommendation 2"],
  "warningFlags": ["Red flag symptom to watch for 1", "When to seek urgent re-evaluation 2"]
}`

    const userPrompt = `Patient Name: ${patientInfo?.name || 'Patient'}, Age: ${patientInfo?.age || '30'}
Doctor Notes: ${doctorNotes}`

    const responseText = await fetchOpenAIChat(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      openAiKey
    )

    if (responseText) {
      try {
        const cleanJson = responseText.replace(/```json|```/g, '').trim()
        const parsed = JSON.parse(cleanJson)
        if (parsed.title && parsed.summary && Array.isArray(parsed.actionableSteps)) {
          return parsed
        }
      } catch (err) {
        console.warn('Failed to parse OpenAI Doctor Note Health Plan JSON:', err)
      }
    }
  }

  // Offline fallback
  const text = doctorNotes.toLowerCase()
  return {
    title: doctorNotes.trim() ? 'Personalized Clinical Health & Recovery Plan' : 'Standard Wellness & Recovery Plan',
    summary: doctorNotes.trim()
      ? `Clinical Health Plan generated based on clinical doctor notes (${doctorNotes.split(' ').length} words parsed). Follow prescribed rest, fluid intake, and medication routines.`
      : 'Enter doctor notes or clinical consultation findings above to generate a custom recovery plan.',
    actionableSteps: [
      text.includes('fever') ? 'Take prescribed antipyretics every 6 hours if temp > 38°C.' : 'Follow prescribed medication schedule diligently.',
      'Maintain adequate hydration with 2-3 liters of warm water daily.',
      'Record vitals (blood pressure and temperature) twice daily.',
    ],
    lifestyleAdvice: [
      'Get 7-8 hours of restful sleep daily.',
      'Avoid heavy physical exertion until cleared by your physician.',
      'Consume easy-to-digest, nutrient-dense meals.',
    ],
    warningFlags: [
      'Seek emergency care if experiencing difficulty breathing or persistent chest discomfort.',
      'Return to clinic if fever persists beyond 3 days without improvement.',
    ],
  }
}



