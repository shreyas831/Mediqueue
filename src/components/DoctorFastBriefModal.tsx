import { useState } from 'react'
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  HeartPulse,
  Maximize2,
  ShieldAlert,
  Sparkles,
  X,
  Zap,
} from 'lucide-react'
import type { QueueToken } from '../types'
import { generateDoctorFastSnapshot, type DoctorFastSnapshot } from '../lib/queueInsights'

type DoctorFastBriefModalProps = {
  isOpen: boolean
  token: QueueToken | null
  onClose: () => void
  onCallPatient?: (token: QueueToken) => void
  onOpenFullChart?: (token: QueueToken) => void
  onEscalatePriority?: (token: QueueToken) => void
}

export function DoctorFastBriefModal({
  isOpen,
  token,
  onClose,
  onCallPatient,
  onOpenFullChart,
  onEscalatePriority,
}: DoctorFastBriefModalProps) {
  const [copiedBrief, setCopiedBrief] = useState(false)
  const [calledNotice, setCalledNotice] = useState(false)

  if (!isOpen || !token) return null

  const snapshot: DoctorFastSnapshot = generateDoctorFastSnapshot(token)

  const handleCopySummary = () => {
    const text = `PATIENT RAPID BRIEF (${snapshot.tokenCode}):\n${snapshot.oneSentenceBrief}\nVitals: BP ${snapshot.vitals.bp.value}, HR ${snapshot.vitals.hr.value}, SpO2 ${snapshot.vitals.spo2.value}, Temp ${snapshot.vitals.temp.value}\nTriage: ${snapshot.triageLevel} (${snapshot.triageScore}/100)`
    navigator.clipboard.writeText(text)
    setCopiedBrief(true)
    setTimeout(() => setCopiedBrief(false), 2000)
  }

  const handleCallIn = () => {
    setCalledNotice(true)
    if (onCallPatient) {
      onCallPatient(token)
    }
    setTimeout(() => setCalledNotice(false), 3000)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm animate-reveal font-sans">
      <div className="relative w-full max-w-2xl rounded-[2rem] border border-slate-200 bg-white p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-md">
              <Zap className="h-6 w-6 text-[#8fe5dc]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xl font-black text-slate-900">{snapshot.patientName}</span>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-black text-slate-800">
                  {snapshot.tokenCode}
                </span>
                <span className="text-xs text-slate-500 font-bold">Age: {snapshot.age}</span>
              </div>
              <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500">
                <span className="font-semibold text-[#0c6b7a]">{snapshot.service}</span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  Waiting {snapshot.waitTimeMins} mins
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`rounded-full px-3 py-1 text-xs font-black uppercase tracking-wider ${
                snapshot.riskBand === 'emergency'
                  ? 'bg-red-100 text-red-800 border border-red-300 animate-pulse'
                  : snapshot.riskBand === 'urgent'
                    ? 'bg-amber-100 text-amber-900 border border-amber-300'
                    : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
              }`}
            >
              {snapshot.triageLevel} ({snapshot.triageScore}/100)
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* 15-Second Clinical Essence Hero Box */}
        <div className="rounded-2xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 via-white to-slate-50 p-4 space-y-2 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-indigo-950">
              <Sparkles className="h-4 w-4 text-indigo-600" />
              Doctor&apos;s 15-Second Clinical Intake Brief
            </div>
            <button
              type="button"
              onClick={handleCopySummary}
              className="inline-flex items-center gap-1 rounded-md bg-white border border-indigo-200 px-2 py-0.5 text-[0.68rem] font-bold text-indigo-700 hover:bg-indigo-50 transition"
            >
              {copiedBrief ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              {copiedBrief ? 'Copied' : 'Copy Brief'}
            </button>
          </div>
          <p className="text-sm font-bold text-slate-900 leading-snug">
            {snapshot.oneSentenceBrief}
          </p>
        </div>

        {/* Vitals Traffic Light Grid */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-[#0c6b7a]" />
              Recorded Vitals Traffic Lights
            </span>
            <span className="text-[0.65rem] text-slate-400">Normal / Warning / Critical</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {/* BP */}
            <div
              className={`rounded-xl border p-2.5 text-center transition ${
                snapshot.vitals.bp.status === 'high'
                  ? 'border-red-300 bg-red-50 text-red-950'
                  : snapshot.vitals.bp.status === 'elevated'
                    ? 'border-amber-300 bg-amber-50 text-amber-950'
                    : 'border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              <div className="text-[0.65rem] font-bold uppercase text-slate-500">Blood Pressure</div>
              <div className="text-sm font-black mt-0.5">{snapshot.vitals.bp.value}</div>
              <div className="text-[0.62rem] font-semibold uppercase mt-0.5">
                {snapshot.vitals.bp.status === 'high' ? '🔴 High' : snapshot.vitals.bp.status === 'elevated' ? '🟡 Elevated' : '🟢 Normal'}
              </div>
            </div>

            {/* Heart Rate */}
            <div
              className={`rounded-xl border p-2.5 text-center transition ${
                snapshot.vitals.hr.status === 'tachycardia'
                  ? 'border-red-300 bg-red-50 text-red-950'
                  : snapshot.vitals.hr.status === 'bradycardia'
                    ? 'border-amber-300 bg-amber-50 text-amber-950'
                    : 'border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              <div className="text-[0.65rem] font-bold uppercase text-slate-500">Heart Rate</div>
              <div className="text-sm font-black mt-0.5">{snapshot.vitals.hr.value}</div>
              <div className="text-[0.62rem] font-semibold uppercase mt-0.5">
                {snapshot.vitals.hr.status === 'tachycardia' ? '🔴 Tachycardia' : snapshot.vitals.hr.status === 'bradycardia' ? '🟡 Low' : '🟢 Normal'}
              </div>
            </div>

            {/* Temp */}
            <div
              className={`rounded-xl border p-2.5 text-center transition ${
                snapshot.vitals.temp.status === 'fever'
                  ? 'border-red-300 bg-red-50 text-red-950'
                  : 'border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              <div className="text-[0.65rem] font-bold uppercase text-slate-500">Temp</div>
              <div className="text-sm font-black mt-0.5">{snapshot.vitals.temp.value}</div>
              <div className="text-[0.62rem] font-semibold uppercase mt-0.5">
                {snapshot.vitals.temp.status === 'fever' ? '🔴 Fever' : '🟢 Normal'}
              </div>
            </div>

            {/* SpO2 */}
            <div
              className={`rounded-xl border p-2.5 text-center transition ${
                snapshot.vitals.spo2.status === 'hypoxia'
                  ? 'border-red-300 bg-red-50 text-red-950'
                  : 'border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              <div className="text-[0.65rem] font-bold uppercase text-slate-500">SpO2 Oxygen</div>
              <div className="text-sm font-black mt-0.5">{snapshot.vitals.spo2.value}</div>
              <div className="text-[0.62rem] font-semibold uppercase mt-0.5">
                {snapshot.vitals.spo2.status === 'hypoxia' ? '🔴 Low O2' : '🟢 Normal'}
              </div>
            </div>

            {/* Blood Sugar */}
            <div
              className={`rounded-xl border p-2.5 text-center transition ${
                snapshot.vitals.sugar.status === 'high'
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-slate-200 bg-slate-50 text-slate-800'
              }`}
            >
              <div className="text-[0.65rem] font-bold uppercase text-slate-500">Blood Sugar</div>
              <div className="text-sm font-black mt-0.5">{snapshot.vitals.sugar.value}</div>
              <div className="text-[0.62rem] font-semibold uppercase mt-0.5">
                {snapshot.vitals.sugar.status === 'high' ? '🟡 High' : '🟢 Normal'}
              </div>
            </div>
          </div>
        </div>

        {/* Allergies & Red Flags */}
        <div className="grid gap-3 sm:grid-cols-2">
          {/* Allergies */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
            <span className="text-[0.68rem] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1">
              <ShieldAlert className="h-3.5 w-3.5 text-slate-600" />
              Documented Allergies
            </span>
            <div className="text-xs font-bold text-slate-900">
              {snapshot.allergies ? (
                <span className="rounded bg-rose-100 text-rose-800 px-2 py-0.5">
                  ⚠️ {snapshot.allergies}
                </span>
              ) : (
                <span className="text-slate-500 font-medium">None reported</span>
              )}
            </div>
          </div>

          {/* Red Flag Alerts */}
          <div className="rounded-xl border border-red-200 bg-red-50/70 p-3 space-y-1">
            <span className="text-[0.68rem] font-black uppercase tracking-wider text-red-800 flex items-center gap-1">
              <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
              Critical Red Flag Signs
            </span>
            <ul className="text-xs text-red-950 space-y-0.5 font-medium">
              {snapshot.redFlags.length > 0 ? (
                snapshot.redFlags.slice(0, 2).map((flag, idx) => (
                  <li key={idx} className="flex items-start gap-1">
                    <span className="text-red-600 font-bold">•</span>
                    <span>{flag}</span>
                  </li>
                ))
              ) : (
                <li className="text-slate-600">No acute red flags flagged by triage.</li>
              )}
            </ul>
          </div>
        </div>

        {/* Recommended Investigations & Rapid Action Steps */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 space-y-1.5">
            <span className="text-[0.68rem] font-black uppercase tracking-wider text-indigo-950 flex items-center gap-1">
              <HeartPulse className="h-3.5 w-3.5 text-indigo-600" />
              Recommended Stat Labs / Bedside
            </span>
            <ul className="space-y-1 text-xs text-slate-800">
              {snapshot.recommendedInvestigations.map((inv, idx) => (
                <li key={idx} className="flex items-start gap-1.5">
                  <span className="text-indigo-600 font-bold">›</span>
                  <span>{inv}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
            <span className="text-[0.68rem] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              30-Second Doctor Action Checklist
            </span>
            <ul className="space-y-1 text-xs text-slate-700">
              {snapshot.priorityActions.map((act, idx) => (
                <li key={idx} className="flex items-start gap-1.5">
                  <span className="text-emerald-600 font-bold">•</span>
                  <span>{act}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {calledNotice && (
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-xs font-bold text-emerald-900 flex items-center gap-2 animate-reveal">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            Patient {snapshot.patientName} called to examination room!
          </div>
        )}

        {/* Quick Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div className="flex items-center gap-2">
            {onEscalatePriority && (
              <button
                type="button"
                onClick={() => onEscalatePriority(token)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100 transition"
              >
                <AlertCircle className="h-3.5 w-3.5" />
                Escalate to Emergency
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {onOpenFullChart && (
              <button
                type="button"
                onClick={() => onOpenFullChart(token)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 transition"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                Full Patient EMR
              </button>
            )}
            <button
              type="button"
              onClick={handleCallIn}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0c6b7a] px-5 py-2.5 text-xs font-bold text-white shadow-md hover:bg-[#09525e] transition"
            >
              <BellRing className="h-3.5 w-3.5 text-[#8fe5dc]" />
              Call Patient In Now
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
