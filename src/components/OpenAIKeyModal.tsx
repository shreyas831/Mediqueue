import { useState } from 'react'
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, Sparkles, Trash2, X, XCircle } from 'lucide-react'
import { getStoredOpenAIKey, saveOpenAIKey, validateOpenAIKey, isOpenAiKeyFromEnv } from '../lib/aiService'

type OpenAIKeyModalProps = {
  isOpen: boolean
  onClose: () => void
  onKeySaved?: () => void
}

export function OpenAIKeyModal({ isOpen, onClose, onKeySaved }: OpenAIKeyModalProps) {
  const currentKey = getStoredOpenAIKey()
  const [keyInput, setKeyInput] = useState(currentKey)
  const [showKey, setShowKey] = useState(false)
  const [validating, setValidating] = useState(false)
  const [validationResult, setValidationResult] = useState<{ valid: boolean; message: string } | null>(null)
  const [savedSuccess, setSavedSuccess] = useState(false)

  if (!isOpen) return null

  const handleTestKey = async () => {
    if (!keyInput.trim()) {
      setValidationResult({ valid: false, message: 'Please enter an OpenAI API key starting with "sk-".' })
      return
    }

    setValidating(true)
    setValidationResult(null)
    setSavedSuccess(false)

    try {
      const res = await validateOpenAIKey(keyInput)
      setValidationResult({
        valid: res.valid,
        message: res.message || (res.valid ? 'OpenAI key verified successfully!' : 'Validation failed.'),
      })
    } finally {
      setValidating(false)
    }
  }

  const handleSave = () => {
    saveOpenAIKey(keyInput)
    setSavedSuccess(true)
    onKeySaved?.()
    setTimeout(() => {
      setSavedSuccess(false)
      onClose()
    }, 900)
  }

  const handleClear = () => {
    saveOpenAIKey('')
    setKeyInput('')
    setValidationResult(null)
    setSavedSuccess(false)
    onKeySaved?.()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-reveal">
      <div
        className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl text-slate-900 space-y-5"
        role="dialog"
        aria-labelledby="openai-modal-title"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0c6b7a] text-white shadow-md">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 id="openai-modal-title" className="text-lg font-black text-slate-900">
                Configure OpenAI API Key
              </h2>
              <p className="text-xs text-slate-500">Power live dual-perspective analysis for users &amp; doctors</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Current Status Badge */}
        <div
          className={`flex items-center justify-between rounded-2xl p-3.5 text-xs font-semibold ${
            currentKey
              ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${currentKey ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
            <span>
              {currentKey
                ? 'OpenAI Connected (GPT-4o-mini active)'
                : 'Using Offline Clinical Rule Engine (No OpenAI Key)'}
            </span>
          </div>
          {currentKey && (
            <span className="text-[0.65rem] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded-full">
              {isOpenAiKeyFromEnv() ? 'Loaded from .env' : 'Key configured'}
            </span>
          )}
        </div>

        {/* Key Input */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
              OpenAI API Key
            </label>
            <span className="text-[0.65rem] text-slate-400 font-medium">
              Supported in <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700">.env</code> &amp; browser
            </span>
          </div>
          <div className="relative">
            <input
              type={showKey ? 'text' : 'password'}
              value={keyInput}
              onChange={(e) => {
                setKeyInput(e.target.value)
                setValidationResult(null)
                setSavedSuccess(false)
              }}
              placeholder="sk-proj-..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3 pl-4 pr-11 text-xs text-slate-900 font-mono outline-none focus:border-[#0c6b7a] focus:bg-white"
            />
            <button
              type="button"
              onClick={() => setShowKey(!showKey)}
              className="absolute right-3 top-3 text-slate-400 hover:text-slate-600"
              title={showKey ? 'Hide key' : 'Show key'}
            >
              {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <p className="text-[0.7rem] text-slate-400 leading-normal">
            Your API key is saved locally in your browser storage. It is never logged or sent to any server other than{' '}
            <code className="text-slate-600">api.openai.com</code>.
          </p>
        </div>

        {/* Validation Feedback */}
        {validationResult && (
          <div
            className={`flex items-start gap-2 rounded-2xl p-3 text-xs font-semibold ${
              validationResult.valid
                ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {validationResult.valid ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
            )}
            <div>{validationResult.message}</div>
          </div>
        )}

        {savedSuccess && (
          <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-bold text-emerald-800">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            OpenAI API Key successfully saved and active!
          </div>
        )}

        {/* Dual Analysis Capability Explanation */}
        <div className="rounded-2xl border border-slate-100 bg-[#f7fcfa] p-4 text-xs text-slate-600 space-y-2">
          <div className="font-bold text-[#0c6b7a] flex items-center gap-1.5 uppercase text-[0.7rem] tracking-wider">
            <Sparkles className="h-3.5 w-3.5" />
            What OpenAI Analyzes &amp; Generates
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[0.75rem]">
            <div className="bg-white p-2.5 rounded-xl border border-slate-100">
              <strong className="block text-slate-800 font-bold mb-1">👤 For the User / Patient:</strong>
              <span className="text-slate-600 text-[0.7rem] leading-relaxed block">
                Plain-language symptom breakdown, immediate safe self-care steps, red flag warnings, and questions to ask their doctor.
              </span>
            </div>
            <div className="bg-white p-2.5 rounded-xl border border-slate-100">
              <strong className="block text-slate-800 font-bold mb-1">🩺 For the Doctor:</strong>
              <span className="text-slate-600 text-[0.7rem] leading-relaxed block">
                Differential diagnoses, recommended lab &amp; imaging tests (ECG, Troponin, CBC), clinical action plan, and a copyable SOAP note.
              </span>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
          <div>
            {currentKey && (
              <button
                type="button"
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-red-600 hover:bg-red-50 rounded-xl transition"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove Key
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTestKey}
              disabled={validating || !keyInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 transition disabled:opacity-50"
            >
              {validating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Testing...
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 text-[#0c6b7a]" />
                  Test Key
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleSave}
              className="rounded-xl bg-[#0c6b7a] px-5 py-2 text-xs font-bold text-white shadow-md hover:bg-[#09525e] transition"
            >
              Save &amp; Activate
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

