import React, { useState, useEffect, useRef } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAuthStore } from '@/store/auth-store'
import { testSupabaseConnection, getSupabaseAuthTokenSnapshot } from '@/lib/supabase'
import { QshellLoader } from '@/components/ui/qshell-loader'
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  LogOut,
  ShieldCheck,
  Server,
  Loader2,
  CheckCircle2,
  AlertCircle,
  ChevronRight,
  Copy,
  KeyRound,
  ArrowLeft,
  Check,
  Terminal,
} from 'lucide-react'
import { useToast } from '@/components/ui/toast'
import { useTranslation } from '@/i18n'

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </svg>
  )
}

const SAVED_EMAIL_KEY = 'qshell_saved_auth_email'
const OTP_LENGTH = 8

/**
 * 8 位独立数字验证码分段输入组件（对标 Linear / Stripe 交互）
 */
interface OtpPinInputProps {
  value: string
  onChange: (val: string) => void
  disabled?: boolean
  autoFocus?: boolean
  onComplete?: (val: string) => void
  length?: number
}

function OtpPinInput({ value, onChange, disabled, autoFocus, onComplete, length = 8 }: OtpPinInputProps) {
  const inputsRef = useRef<(HTMLInputElement | null)[]>([])
  const digits = value.padEnd(length, ' ').slice(0, length).split('')

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault()
      const arr = value.split('')
      if (arr[index]) {
        arr[index] = ''
        onChange(arr.join(''))
      } else if (index > 0) {
        arr[index - 1] = ''
        onChange(arr.join(''))
        inputsRef.current[index - 1]?.focus()
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault()
      inputsRef.current[index - 1]?.focus()
    } else if (e.key === 'ArrowRight' && index < length - 1) {
      e.preventDefault()
      inputsRef.current[index + 1]?.focus()
    }
  }

  const handleChange = (index: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const rawChar = e.target.value.slice(-1)
    if (!/^\d$/.test(rawChar)) return

    const arr = value.split('')
    arr[index] = rawChar
    const newVal = arr.join('')
    onChange(newVal)

    if (index < length - 1) {
      inputsRef.current[index + 1]?.focus()
    }
    if (newVal.length === length && onComplete) {
      onComplete(newVal)
    }
  }

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, length)
    if (pasted) {
      onChange(pasted)
      const nextIdx = Math.min(pasted.length, length - 1)
      inputsRef.current[nextIdx]?.focus()
      if (pasted.length === length && onComplete) {
        onComplete(pasted)
      }
    }
  }

  const splitIndex = Math.floor(length / 2)

  return (
    <div className="flex items-center justify-center gap-1.5 py-2" onPaste={handlePaste}>
      {Array.from({ length }, (_, i) => (
        <div key={i} className="flex items-center">
          {i === splitIndex && (
            <span className="mx-1 text-muted-foreground/40 font-bold select-none">•</span>
          )}
          <input
            ref={(el) => {
              inputsRef.current[i] = el
            }}
            type="text"
            inputMode="numeric"
            maxLength={1}
            value={digits[i] === ' ' ? '' : digits[i]}
            disabled={disabled}
            autoFocus={autoFocus && i === 0}
            onChange={(e) => handleChange(i, e)}
            onKeyDown={(e) => handleKeyDown(i, e)}
            className={`text-center font-mono font-bold rounded-xl border border-border/80 bg-muted/30 focus:border-primary focus:ring-2 focus:ring-primary/25 focus:bg-background transition-all outline-none shadow-xs text-foreground ${
              length === 8 ? 'h-11 w-9 text-base' : 'h-12 w-11 text-lg'
            }`}
          />
        </div>
      ))}
    </div>
  )
}

function getPasswordStrength(pwd: string, t: (key: string) => string) {
  if (!pwd) return { score: 0, label: '', color: 'bg-muted' }
  let score = 0
  if (pwd.length >= 6) score += 1
  if (pwd.length >= 8) score += 1
  if (/[0-9]/.test(pwd) && /[a-zA-Z]/.test(pwd)) score += 1
  if (/[^a-zA-Z0-9]/.test(pwd) && pwd.length >= 8) score += 1

  if (pwd.length < 6) {
    return { score: 1, label: t('auth_dlg_pwd_too_short'), color: 'bg-destructive' }
  }
  if (score <= 1) {
    return { score: 1, label: t('auth_dlg_pwd_weak'), color: 'bg-destructive' }
  }
  if (score === 2) {
    return { score: 2, label: t('auth_dlg_pwd_medium'), color: 'bg-amber-500' }
  }
  if (score === 3) {
    return { score: 3, label: t('auth_dlg_pwd_good'), color: 'bg-blue-500' }
  }
  return { score: 4, label: t('auth_dlg_pwd_strong'), color: 'bg-emerald-500' }
}

export function AuthDialog() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const isOpen = useAuthStore((s) => s.isAuthDialogOpen)
  const closeDialog = useAuthStore((s) => s.closeAuthDialog)
  const user = useAuthStore((s) => s.user)
  const session = useAuthStore((s) => s.session)
  const isAuthenticated = Boolean(user && session)
  const isConfigured = useAuthStore((s) => s.isConfigured)
  const isCustomConfig = useAuthStore((s) => s.isCustomConfig)
  const supabaseUrl = useAuthStore((s) => s.supabaseUrl)
  const signInWithPassword = useAuthStore((s) => s.signInWithPassword)
  const signUpWithPassword = useAuthStore((s) => s.signUpWithPassword)
  const signInWithOtp = useAuthStore((s) => s.signInWithOtp)
  const verifyOtp = useAuthStore((s) => s.verifyOtp)
  const resetPasswordForEmail = useAuthStore((s) => s.resetPasswordForEmail)
  const resendVerificationEmail = useAuthStore((s) => s.resendVerificationEmail)
  const signInWithGitHub = useAuthStore((s) => s.signInWithGitHub)
  const setSessionFromToken = useAuthStore((s) => s.setSessionFromToken)
  const updatePassword = useAuthStore((s) => s.updatePassword)
  const signOut = useAuthStore((s) => s.signOut)
  const updateCustomConfig = useAuthStore((s) => s.updateCustomConfig)
  const resetToDefaultConfig = useAuthStore((s) => s.resetToDefaultConfig)

  // 顶层认证模式：'login' | 'register' | 'register-verify' | 'forgot'
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'register-verify' | 'forgot'>('login')
  // 邮箱登录子模式：'password' (密码登录) | 'otp' (免密验证码登录)
  const [emailLoginType, setEmailLoginType] = useState<'password' | 'otp'>('password')
  const [otpStep, setOtpStep] = useState<'request' | 'verify'>('request')

  // 表单状态
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [rememberEmail, setRememberEmail] = useState(true)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [successMessage, setSuccessMessage] = useState('')

  // 待激活邮箱暂存
  const [confirmSentEmail, setConfirmSentEmail] = useState('')

  // 倒计时状态
  const [otpCountdown, setOtpCountdown] = useState(0)
  const [resendCountdown, setResendCountdown] = useState(0)

  // 自建 / 自定义配置展开状态
  const [showCustomConfig, setShowCustomConfig] = useState(false)
  const [customUrl, setCustomUrl] = useState('')
  const [customKey, setCustomKey] = useState('')
  const [isTestingConfig, setIsTestingConfig] = useState(false)

  // 跨端凭据导入状态
  const [showImportToken, setShowImportToken] = useState(false)
  const [tokenInput, setTokenInput] = useState('')

  // 登录态独立密码设置/修改状态
  const [showSetPassword, setShowSetPassword] = useState(false)
  const [newPasswordInput, setNewPasswordInput] = useState('')
  const [confirmNewPasswordInput, setConfirmNewPasswordInput] = useState('')
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false)
  const [showNewPassword, setShowNewPassword] = useState(false)

  // 初始加载记住的邮箱
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SAVED_EMAIL_KEY)
      if (saved) {
        setEmail(saved)
      }
    } catch {
      /* ignore */
    }
  }, [])

  // 倒计时管理器
  useEffect(() => {
    if (otpCountdown <= 0 && resendCountdown <= 0) return
    const timer = setInterval(() => {
      setOtpCountdown((c) => (c > 0 ? c - 1 : 0))
      setResendCountdown((c) => (c > 0 ? c - 1 : 0))
    }, 1000)
    return () => clearInterval(timer)
  }, [otpCountdown, resendCountdown])

  // 当用户处于有效登录状态时，清空临时表单与核验流程，避免登出后状态错位残留
  useEffect(() => {
    if (user && session) {
      setAuthMode('login')
      setEmailLoginType('password')
      setOtpStep('request')
      setOtpCode('')
      setConfirmSentEmail('')
      setErrorMessage('')
      setSuccessMessage('')
    }
  }, [user, session])

  const saveEmailPreference = (mail: string) => {
    try {
      if (rememberEmail && mail) {
        localStorage.setItem(SAVED_EMAIL_KEY, mail.trim())
      }
    } catch {
      /* ignore */
    }
  }

  // 为当前已登录账号设置或修改独立登录密码
  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newPasswordInput || newPasswordInput.length < 6) {
      toast.error(t('auth_dlg_err_pwd_min_length'))
      return
    }
    if (newPasswordInput !== confirmNewPasswordInput) {
      toast.error(t('auth_dlg_err_pwd_mismatch'))
      return
    }

    setIsUpdatingPassword(true)
    try {
      const res = await updatePassword(newPasswordInput)
      if (res.error) {
        toast.error(t('auth_dlg_set_pwd_failed', { error: res.error }))
      } else {
        toast.success(t('auth_dlg_set_pwd_success'))
        setShowSetPassword(false)
        setNewPasswordInput('')
        setConfirmNewPasswordInput('')
      }
    } finally {
      setIsUpdatingPassword(false)
    }
  }

  // 密码登录
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage('')
    setSuccessMessage('')
    if (!email.trim() || !password) {
      setErrorMessage(t('auth_dlg_err_enter_email_pwd'))
      return
    }

    setIsSubmitting(true)
    try {
      saveEmailPreference(email)
      const res = await signInWithPassword(email, password)
      if (res.error) {
        setErrorMessage(res.error)
      } else {
        toast.success(t('auth_dlg_login_success'))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 账号注册
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage('')
    setSuccessMessage('')
    if (!email.trim() || !password) {
      setErrorMessage(t('auth_dlg_err_enter_email_pwd_short'))
      return
    }
    if (password.length < 6) {
      setErrorMessage(t('auth_dlg_err_pwd_min_length'))
      return
    }
    if (password !== confirmPassword) {
      setErrorMessage(t('auth_dlg_err_pwd_mismatch'))
      return
    }

    setIsSubmitting(true)
    try {
      saveEmailPreference(email)
      const res = await signUpWithPassword(email, password)
      if (res.error) {
        setErrorMessage(res.error)
      } else if (res.needConfirm) {
        setConfirmSentEmail(email.trim())
        setOtpCode('')
        setResendCountdown(60)
        setAuthMode('register-verify')
        toast.info(t('auth_dlg_reg_otp_sent_toast'))
      } else {
        toast.success(t('auth_dlg_reg_success_auto_login'))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 发送登录 OTP 验证码
  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    setErrorMessage('')
    setSuccessMessage('')
    if (!email.trim()) {
      setErrorMessage(t('auth_dlg_err_enter_otp_email'))
      return
    }

    setIsSubmitting(true)
    try {
      saveEmailPreference(email)
      const res = await signInWithOtp(email)
      if (res.error) {
        setErrorMessage(res.error)
      } else {
        setOtpStep('verify')
        setOtpCountdown(60)
        setSuccessMessage(t('auth_dlg_otp_sent_msg', { email: email.trim() }))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 核验登录 OTP 验证码
  const handleVerifyOtp = async (codeToVerify?: string) => {
    const code = (codeToVerify || otpCode).trim()
    if (!code || code.length < OTP_LENGTH) {
      setErrorMessage(t('auth_dlg_err_incomplete_otp', { length: OTP_LENGTH }))
      return
    }

    setErrorMessage('')
    setSuccessMessage('')
    setIsSubmitting(true)
    try {
      const res = await verifyOtp(email, code)
      if (res.error) {
        setErrorMessage(res.error)
      } else {
        toast.success(t('auth_dlg_otp_verified_toast'))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 核验注册验证码（type: 'signup'）
  const handleVerifySignupOtp = async (codeToVerify?: string) => {
    const code = (codeToVerify || otpCode).trim()
    if (!code || code.length < OTP_LENGTH) {
      setErrorMessage(t('auth_dlg_err_incomplete_otp', { length: OTP_LENGTH }))
      return
    }

    setErrorMessage('')
    setSuccessMessage('')
    setIsSubmitting(true)
    try {
      const targetEmail = confirmSentEmail || email.trim()
      const res = await verifyOtp(targetEmail, code, 'signup')
      // 如果 signup 类型因实例配置报错，备用尝试 email 类型
      if (res.error) {
        const fallback = await verifyOtp(targetEmail, code, 'email')
        if (fallback.error) {
          setErrorMessage(res.error)
        } else {
          toast.success(t('auth_dlg_signup_verified_toast'))
        }
      } else {
        toast.success(t('auth_dlg_signup_verified_toast'))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 找回密码
  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage('')
    setSuccessMessage('')
    if (!email.trim()) {
      setErrorMessage(t('auth_dlg_err_enter_reg_email'))
      return
    }

    setIsSubmitting(true)
    try {
      const res = await resetPasswordForEmail(email)
      if (res.error) {
        setErrorMessage(res.error)
      } else {
        setResendCountdown(60)
        setSuccessMessage(t('auth_dlg_reset_email_sent', { email: email.trim() }))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 重发激活邮件
  const handleResendConfirm = async () => {
    const target = confirmSentEmail || email.trim()
    if (!target) return
    setIsSubmitting(true)
    try {
      const res = await resendVerificationEmail(target)
      if (res.error) {
        setErrorMessage(res.error)
      } else {
        setResendCountdown(60)
        toast.success(t('auth_dlg_activation_resent', { email: target }))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // GitHub 一键快捷登录
  const handleGitHubLogin = async () => {
    setErrorMessage('')
    setSuccessMessage('')
    setIsSubmitting(true)
    try {
      const res = await signInWithGitHub()
      if (res.error) {
        setErrorMessage(res.error)
      } else {
        toast.info(t('auth_dlg_github_opening_browser'))
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  // 保存自定义 Supabase 配置
  const handleSaveCustomConfig = async () => {
    if (!customUrl.trim() || !customKey.trim()) {
      setErrorMessage(t('auth_dlg_err_config_empty'))
      return
    }
    setIsTestingConfig(true)
    const test = await testSupabaseConnection(customUrl, customKey)
    setIsTestingConfig(false)
    if (!test.success) {
      setErrorMessage(t('auth_dlg_config_test_failed', { error: test.error || '' }))
      return
    }
    await updateCustomConfig(customUrl, customKey)
    toast.success(t('auth_dlg_custom_node_saved'))
    setShowCustomConfig(false)
    setErrorMessage('')
  }

  const pwdStrength = getPasswordStrength(password, t)
  const isPwdLengthOk = password.length >= 6
  const isPwdHasLetters = /[a-zA-Z]/.test(password)
  const isPwdHasNumbers = /[0-9]/.test(password)

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && closeDialog()}>
      <DialogContent className="max-w-[420px] max-h-[min(90vh,760px)] flex flex-col p-0 overflow-hidden bg-card/98 backdrop-blur-2xl border border-border/70 rounded-2xl shadow-2xl">
        {isAuthenticated ? (
          // ══════════════════════════════════════════════════════
          // 已登录态: 个人安全金库卡片
          // ══════════════════════════════════════════════════════
          <div className="relative p-6 space-y-5 overflow-y-auto max-h-[min(90vh,760px)] [scrollbar-gutter:stable] min-w-0">
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-20 bg-primary/10 blur-2xl pointer-events-none rounded-full" />

            <DialogHeader className="text-left space-y-1">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-gradient-to-b from-primary/20 to-primary/5 border border-primary/20 flex items-center justify-center text-primary shadow-xs">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <DialogTitle className="text-base font-bold text-foreground">{t('auth_dlg_vault_title')}</DialogTitle>
                  <DialogDescription className="text-xs text-muted-foreground">
                    {t('auth_dlg_vault_desc')}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="p-4 rounded-xl border border-border/60 bg-muted/20 space-y-3.5">
              <div className="flex items-center gap-3">
                <div className="relative">
                  <div className="h-11 w-11 rounded-full bg-primary/10 border border-primary/25 flex items-center justify-center font-bold text-primary text-sm uppercase shadow-inner">
                    {user?.email?.slice(0, 2) || 'QS'}
                  </div>
                  <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full bg-emerald-500 border-2 border-card" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate text-foreground">{user?.email || t('auth_dlg_github_account')}</p>
                  <p className="text-[11px] text-muted-foreground truncate flex items-center gap-1.5 mt-0.5">
                    {user?.app_metadata?.provider === 'github' ? (
                      <span className="flex items-center gap-1 text-foreground/80">
                        <GitHubIcon className="h-3 w-3" /> GitHub OAuth
                      </span>
                    ) : (
                      <span>{t('auth_dlg_email_account')}</span>
                    )}
                    <span>·</span>
                    <span className="text-emerald-500 font-medium">{t('auth_dlg_status_synced')}</span>
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-border/40 grid grid-cols-2 gap-2 text-[11px]">
                <div className="space-y-0.5">
                  <span className="text-[10px] text-muted-foreground block">{t('auth_dlg_storage_node')}</span>
                  <span className="truncate block font-mono text-[10px] text-foreground font-medium">
                    {supabaseUrl ? new URL(supabaseUrl).hostname : t('auth_dlg_official_cloud')}
                  </span>
                </div>
                <div className="space-y-0.5">
                  <span className="text-[10px] text-muted-foreground block">{t('auth_dlg_encryption_status')}</span>
                  <span className="text-emerald-500 font-medium flex items-center gap-1 text-[11px]">
                    <ShieldCheck className="h-3.5 w-3.5" /> {t('auth_dlg_e2ee_badge')}
                  </span>
                </div>
              </div>
            </div>

            <Button
              variant="outline"
              size="sm"
              className="w-full text-xs h-9.5 gap-1.5 border-dashed border-primary/40 text-primary hover:bg-primary/5 hover:border-primary font-medium"
              onClick={() => {
                const token = getSupabaseAuthTokenSnapshot()
                if (token) {
                  navigator.clipboard.writeText(token)
                  toast.success(t('auth_dlg_token_copied_toast'))
                } else {
                  toast.error(t('auth_dlg_token_not_found_toast'))
                }
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              {t('auth_dlg_copy_token_btn')}
            </Button>

            {/* 设置 / 修改独立登录密码折叠抽屉 */}
            <div className="space-y-2">
              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs h-9 gap-1.5 border-border/80 hover:bg-muted/50 font-medium text-foreground"
                onClick={() => setShowSetPassword(!showSetPassword)}
              >
                <KeyRound className="h-3.5 w-3.5 text-primary" />
                {showSetPassword ? t('auth_dlg_collapse_pwd_setup') : t('auth_dlg_expand_pwd_setup')}
              </Button>

              {showSetPassword && (
                <form
                  onSubmit={handleUpdatePassword}
                  className="p-3.5 rounded-xl border border-border/70 bg-muted/30 space-y-2.5 text-xs animate-in fade-in zoom-in-95 duration-150 text-left"
                >
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_new_pwd_label')}</label>
                    <div className="relative">
                      <Lock className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        type={showNewPassword ? 'text' : 'password'}
                        placeholder={t('auth_dlg_new_pwd_ph')}
                        value={newPasswordInput}
                        onChange={(e) => setNewPasswordInput(e.target.value)}
                        className="pl-8 pr-8 text-xs h-8.5 rounded-lg border-border/80 bg-background"
                        minLength={6}
                        required
                        disabled={isUpdatingPassword}
                      />
                      <button
                        type="button"
                        className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                      >
                        {showNewPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_confirm_new_pwd_label')}</label>
                    <div className="relative">
                      <Lock className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        type={showNewPassword ? 'text' : 'password'}
                        placeholder={t('auth_dlg_confirm_new_pwd_ph')}
                        value={confirmNewPasswordInput}
                        onChange={(e) => setConfirmNewPasswordInput(e.target.value)}
                        className="pl-8 text-xs h-8.5 rounded-lg border-border/80 bg-background"
                        minLength={6}
                        required
                        disabled={isUpdatingPassword}
                      />
                    </div>
                  </div>

                  <p className="text-[10px] text-muted-foreground leading-normal">
                    {t('auth_dlg_set_pwd_hint')}
                  </p>

                  <Button
                    type="submit"
                    size="sm"
                    className="w-full h-8 text-xs font-semibold rounded-lg shadow-sm"
                    disabled={isUpdatingPassword || !newPasswordInput}
                  >
                    {isUpdatingPassword ? <QshellLoader size="xs" /> : t('auth_dlg_save_pwd_btn')}
                  </Button>
                </form>
              )}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 text-xs h-9 font-medium"
                onClick={closeDialog}
              >
                {t('auth_dlg_back_to_workbench')}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="text-xs h-9 gap-1.5 font-medium"
                onClick={async () => {
                  await signOut()
                  setAuthMode('login')
                  setEmailLoginType('password')
                  setOtpStep('request')
                  setOtpCode('')
                  setConfirmSentEmail('')
                  setErrorMessage('')
                  setSuccessMessage('')
                  toast.success(t('auth_dlg_signed_out_toast'))
                }}
              >
                <LogOut className="h-3.5 w-3.5" />
                {t('auth_dlg_sign_out_btn')}
              </Button>
            </div>
          </div>
        ) : (
          // ══════════════════════════════════════════════════════
          // 未登录态: 按照用户要求精准设计的现代布局
          // 上边和 GitHub 平齐 (GitHub 登录、邮箱登录)，下面是没有账号立即注册
          // ══════════════════════════════════════════════════════
          <div className="relative p-6 space-y-4 overflow-y-auto max-h-[min(90vh,760px)] [scrollbar-gutter:stable] min-w-0">
            {/* 顶部环境光晕 */}
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-56 h-20 bg-primary/10 blur-3xl pointer-events-none rounded-full" />

            {/* 品牌 Header */}
            <div className="space-y-1 relative text-center">
              <div className="inline-flex items-center justify-center h-10 w-10 rounded-2xl bg-gradient-to-b from-primary/20 to-primary/5 border border-primary/25 text-primary shadow-xs mb-1">
                <Terminal className="h-5 w-5" />
              </div>
              <h2 className="text-lg font-bold tracking-tight text-foreground">
                {authMode === 'register'
                  ? t('auth_dlg_mode_register_title')
                  : authMode === 'register-verify'
                  ? t('auth_dlg_mode_verify_title')
                  : authMode === 'forgot'
                  ? t('auth_dlg_mode_forgot_title')
                  : t('auth_dlg_mode_login_title')}
              </h2>
              <p className="text-xs text-muted-foreground">
                {authMode === 'register'
                  ? t('auth_dlg_mode_register_desc')
                  : authMode === 'register-verify'
                  ? t('auth_dlg_mode_verify_desc')
                  : authMode === 'forgot'
                  ? t('auth_dlg_mode_forgot_desc')
                  : t('auth_dlg_mode_login_desc')}
              </p>
            </div>

            {/* 开源未配置提示 */}
            {!isConfigured && (
              <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs space-y-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 text-left">
                    <p className="font-semibold text-amber-500">{t('auth_dlg_offline_mode_title')}</p>
                    <p className="text-muted-foreground text-[11px] leading-relaxed">
                      {t('auth_dlg_offline_mode_desc')}
                    </p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full text-xs h-7.5 gap-1 border-amber-500/30 text-amber-500 hover:bg-amber-500/10"
                  onClick={() => setShowCustomConfig(!showCustomConfig)}
                >
                  <Server className="h-3 w-3" />
                  {showCustomConfig ? t('auth_dlg_collapse_config') : t('auth_dlg_expand_config')}
                </Button>
              </div>
            )}

            {/* 统一错误提示与成功提示条 */}
            {errorMessage && (
              <div className="p-2.5 rounded-xl border border-destructive/40 bg-destructive/10 text-destructive text-xs flex items-center justify-between gap-2 animate-in fade-in duration-150 text-left">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="leading-snug break-all [overflow-wrap:anywhere]">{errorMessage}</span>
                </div>
                {(errorMessage === t('auth_dlg_err_invalid_credentials') ||
                  errorMessage === t('auth_dlg_err_user_not_found') ||
                  /邮箱或密码|未找到|未注册|incorrect email or password|no account found/i.test(errorMessage)) &&
                  authMode === 'login' && (
                  <button
                    type="button"
                    className="shrink-0 text-primary font-semibold hover:underline text-[11px] ml-1 flex items-center gap-0.5"
                    onClick={() => {
                      setAuthMode('register')
                      setErrorMessage('')
                    }}
                  >
                    {t('auth_dlg_register_now')} <ChevronRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
            {successMessage && (
              <div className="p-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-500 text-xs flex items-center gap-2 animate-in fade-in duration-150 text-left">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span className="leading-snug">{successMessage}</span>
              </div>
            )}

            {/* ══════════════════════════════════════════════════════
                主流程 1: 登录视图 (authMode === 'login')
                上边和 GitHub 平齐 (GitHub 登录、邮箱登录)，下面是没有账号立即注册
                ══════════════════════════════════════════════════════ */}
            {authMode === 'login' && (
              <div className="space-y-4">
                {/* ⭐️ 上边平齐并排两个按钮：GitHub 登录 | 邮箱登录 */}
                <div className="grid grid-cols-2 gap-2.5">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10.5 rounded-xl border-border/80 bg-muted/30 hover:bg-muted/70 gap-2 font-medium text-xs transition-all shadow-xs"
                    disabled={isSubmitting || !isConfigured}
                    onClick={handleGitHubLogin}
                  >
                    <GitHubIcon className="h-4 w-4" />
                    <span>{t('auth_dlg_github_login_btn')}</span>
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    className="h-10.5 rounded-xl border border-primary/30 bg-primary/10 text-primary font-semibold gap-2 text-xs transition-all shadow-xs hover:bg-primary/15"
                    onClick={() => {
                      setEmailLoginType('password')
                      setErrorMessage('')
                    }}
                  >
                    <Mail className="h-4 w-4" />
                    <span>{t('auth_dlg_email_login_btn')}</span>
                  </Button>
                </div>

                {/* 邮箱登录主体内容 */}
                {emailLoginType === 'password' ? (
                  // 1. 邮箱密码登录表单
                  <form onSubmit={handlePasswordLogin} className="space-y-3.5 pt-0.5">
                    <div className="space-y-1.5 text-left">
                      <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_email_label')}</label>
                      <div className="relative">
                        <Mail className="absolute left-3 top-3 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          type="email"
                          placeholder="name@company.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="pl-9 text-xs h-9.5 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                          disabled={isSubmitting || !isConfigured}
                          required
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5 text-left">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_login_pwd_label')}</label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="text-[11px] text-muted-foreground hover:text-foreground font-medium"
                            onClick={() => {
                              setEmailLoginType('otp')
                              setOtpStep('request')
                              setErrorMessage('')
                              setSuccessMessage('')
                            }}
                          >
                            {t('auth_dlg_otp_switch_btn')}
                          </button>
                          <span className="text-muted-foreground/30">·</span>
                          <button
                            type="button"
                            className="text-[11px] text-primary hover:underline font-medium"
                            onClick={() => {
                              setAuthMode('forgot')
                              setErrorMessage('')
                              setSuccessMessage('')
                            }}
                          >
                            {t('auth_dlg_forgot_pwd_btn')}
                          </button>
                        </div>
                      </div>
                      <div className="relative">
                        <Lock className="absolute left-3 top-3 h-3.5 w-3.5 text-muted-foreground" />
                        <Input
                          type={showPassword ? 'text' : 'password'}
                          placeholder={t('auth_dlg_login_pwd_ph')}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="pl-9 pr-9 text-xs h-9.5 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                          disabled={isSubmitting || !isConfigured}
                          required
                        />
                        <button
                          type="button"
                          className="absolute right-3 top-3 text-muted-foreground hover:text-foreground"
                          onClick={() => setShowPassword(!showPassword)}
                        >
                          {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-0.5">
                      <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberEmail}
                          onChange={(e) => setRememberEmail(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-border accent-primary"
                        />
                        {t('auth_dlg_remember_email')}
                      </label>
                    </div>

                    <Button
                      type="submit"
                      size="sm"
                      className="w-full text-xs h-10 mt-1 font-semibold rounded-xl shadow-md bg-primary text-primary-foreground hover:bg-primary/95 transition-all"
                      disabled={isSubmitting || !isConfigured}
                    >
                      {isSubmitting ? <QshellLoader size="xs" /> : t('auth_dlg_sign_in_btn')}
                    </Button>
                  </form>
                ) : (
                  // 2. 邮箱免密验证码登录
                  <div className="space-y-3.5 pt-0.5">
                    {otpStep === 'request' ? (
                      <form onSubmit={handleSendOtp} className="space-y-3.5">
                        <div className="space-y-1.5 text-left">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_otp_email_label')}</label>
                            <button
                              type="button"
                              className="text-[11px] text-primary hover:underline font-medium"
                              onClick={() => {
                                setEmailLoginType('password')
                                setErrorMessage('')
                              }}
                            >
                              {t('auth_dlg_use_pwd_instead')}
                            </button>
                          </div>
                          <div className="relative">
                            <Mail className="absolute left-3 top-3 h-3.5 w-3.5 text-muted-foreground" />
                            <Input
                              type="email"
                              placeholder="name@company.com"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="pl-9 text-xs h-9.5 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                              disabled={isSubmitting || !isConfigured}
                              required
                            />
                          </div>
                          <p className="text-[10px] text-muted-foreground pt-0.5">
                            {t('auth_dlg_otp_send_hint')}
                          </p>
                        </div>

                        <Button
                          type="submit"
                          size="sm"
                          className="w-full text-xs h-10 mt-1 font-semibold rounded-xl shadow-md bg-primary text-primary-foreground hover:bg-primary/95 transition-all"
                          disabled={isSubmitting || !isConfigured}
                        >
                          {isSubmitting ? (
                            <QshellLoader size="xs" />
                          ) : (
                            t('auth_dlg_get_otp_btn')
                          )}
                        </Button>
                      </form>
                    ) : (
                      <div className="space-y-3.5">
                        <div className="flex items-center justify-between text-[11px] p-2.5 rounded-xl bg-muted/40 border border-border/50">
                          <div className="flex items-center gap-1.5 truncate">
                            <Mail className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span className="text-muted-foreground">{t('auth_dlg_sent_to')}</span>
                            <span className="font-semibold text-foreground truncate">{email}</span>
                          </div>
                          <button
                            type="button"
                            className="text-primary text-[10px] font-medium hover:underline shrink-0"
                            onClick={() => {
                              setOtpStep('request')
                              setOtpCode('')
                              setErrorMessage('')
                            }}
                          >
                            {t('auth_dlg_change_email')}
                          </button>
                        </div>

                        <div className="space-y-1 text-center">
                          <label className="text-[11px] font-medium text-muted-foreground block text-left px-1">
                            {t('auth_dlg_enter_8digit_otp')}
                          </label>
                          <OtpPinInput
                            value={otpCode}
                            onChange={setOtpCode}
                            disabled={isSubmitting}
                            autoFocus
                            length={OTP_LENGTH}
                            onComplete={(code) => void handleVerifyOtp(code)}
                          />
                        </div>

                        <div className="flex items-center justify-between text-[11px] px-1">
                          <button
                            type="button"
                            className="text-[10px] text-muted-foreground hover:text-foreground"
                            onClick={() => {
                              setEmailLoginType('password')
                              setErrorMessage('')
                            }}
                          >
                            {t('auth_dlg_use_pwd_instead')}
                          </button>
                          <button
                            type="button"
                            disabled={otpCountdown > 0 || isSubmitting}
                            className="text-[11px] text-primary hover:underline disabled:text-muted-foreground disabled:no-underline font-medium"
                            onClick={() => void handleSendOtp()}
                          >
                            {otpCountdown > 0 ? t('auth_dlg_resend_countdown', { sec: otpCountdown }) : t('auth_dlg_resend_otp')}
                          </button>
                        </div>

                        <Button
                          size="sm"
                          className="w-full text-xs h-10 font-semibold rounded-xl shadow-md bg-primary text-primary-foreground hover:bg-primary/95 transition-all"
                          disabled={isSubmitting || otpCode.length < OTP_LENGTH}
                          onClick={() => void handleVerifyOtp()}
                        >
                          {isSubmitting ? (
                            <QshellLoader size="xs" />
                          ) : (
                            t('auth_dlg_verify_and_login')
                          )}
                        </Button>

                        <div className="pt-0.5 text-center">
                          <p className="text-[10px] text-muted-foreground leading-normal">
                            {t('auth_dlg_otp_template_tip_before')}
                            <code className="text-primary font-mono text-[10px]">{`{{ .Token }}`}</code>
                            {t('auth_dlg_otp_template_tip_after')}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ⭐️ 下面是没有账号立即注册！ */}
                <div className="text-center pt-2.5 border-t border-border/40">
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                    onClick={() => {
                      setAuthMode('register')
                      setErrorMessage('')
                      setSuccessMessage('')
                    }}
                  >
                    {t('auth_dlg_no_account')}
                    <span className="text-primary font-semibold hover:underline">{t('auth_dlg_register_now')}</span>
                  </button>
                </div>
              </div>
            )}

            {/* ══════════════════════════════════════════════════════
                主流程 2: 注册新账号 (authMode === 'register')
                ══════════════════════════════════════════════════════ */}
            {authMode === 'register' && (
              <form onSubmit={handleRegister} className="space-y-3 pt-0.5 text-left">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_email_label')}</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      type="email"
                      placeholder="name@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-9 text-xs h-9 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                      disabled={isSubmitting || !isConfigured}
                      required
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_set_pwd_label')}</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      placeholder={t('auth_dlg_set_pwd_ph')}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="pl-9 pr-9 text-xs h-9 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                      disabled={isSubmitting || !isConfigured}
                      required
                      minLength={6}
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>

                  {/* 密码强度指示条 */}
                  {password && (
                    <div className="pt-1.5 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="flex-1 grid grid-cols-4 gap-1 h-1 bg-muted rounded-full overflow-hidden">
                          <div className={`h-full ${pwdStrength.score >= 1 ? pwdStrength.color : 'bg-transparent'}`} />
                          <div className={`h-full ${pwdStrength.score >= 2 ? pwdStrength.color : 'bg-transparent'}`} />
                          <div className={`h-full ${pwdStrength.score >= 3 ? pwdStrength.color : 'bg-transparent'}`} />
                          <div className={`h-full ${pwdStrength.score >= 4 ? pwdStrength.color : 'bg-transparent'}`} />
                        </div>
                        <span className="text-[10px] font-medium text-muted-foreground shrink-0">
                          {pwdStrength.label}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1 text-[10px] text-muted-foreground pt-0.5">
                        <span className={`flex items-center gap-1 ${isPwdLengthOk ? 'text-emerald-500 font-medium' : ''}`}>
                          <Check className={`h-2.5 w-2.5 ${isPwdLengthOk ? 'opacity-100' : 'opacity-30'}`} /> {t('auth_dlg_pwd_rule_len')}
                        </span>
                        <span className={`flex items-center gap-1 ${isPwdHasLetters ? 'text-emerald-500 font-medium' : ''}`}>
                          <Check className={`h-2.5 w-2.5 ${isPwdHasLetters ? 'opacity-100' : 'opacity-30'}`} /> {t('auth_dlg_pwd_rule_letters')}
                        </span>
                        <span className={`flex items-center gap-1 ${isPwdHasNumbers ? 'text-emerald-500 font-medium' : ''}`}>
                          <Check className={`h-2.5 w-2.5 ${isPwdHasNumbers ? 'opacity-100' : 'opacity-30'}`} /> {t('auth_dlg_pwd_rule_numbers')}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_confirm_pwd_label')}</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      type={showConfirmPassword ? 'text' : 'password'}
                      placeholder={t('auth_dlg_confirm_pwd_ph')}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="pl-9 pr-9 text-xs h-9 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                      disabled={isSubmitting || !isConfigured}
                      required
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    >
                      {showConfirmPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  {confirmPassword && confirmPassword !== password && (
                    <p className="text-[10px] text-destructive pt-0.5">{t('auth_dlg_pwd_mismatch_inline')}</p>
                  )}
                </div>

                <Button
                  type="submit"
                  size="sm"
                  className="w-full text-xs h-10 mt-1 font-semibold rounded-xl shadow-md bg-primary text-primary-foreground hover:bg-primary/95 transition-all"
                  disabled={isSubmitting || !isConfigured || (confirmPassword.length > 0 && confirmPassword !== password)}
                >
                  {isSubmitting ? <QshellLoader size="xs" /> : t('auth_dlg_create_account_btn')}
                </Button>

                <div className="text-center pt-2 border-t border-border/40">
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      setAuthMode('login')
                      setErrorMessage('')
                      setSuccessMessage('')
                    }}
                  >
                    {t('auth_dlg_has_account')}
                    <span className="text-primary font-semibold hover:underline">{t('auth_dlg_back_to_login')}</span>
                  </button>
                </div>
              </form>
            )}

            {/* ══════════════════════════════════════════════════════
                主流程 3: 输入注册验证码 (authMode === 'register-verify')
                ══════════════════════════════════════════════════════ */}
            {authMode === 'register-verify' && (
              <div className="space-y-4 text-center py-2 animate-in fade-in zoom-in-95 duration-200">
                <div className="h-12 w-12 rounded-2xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center mx-auto shadow-xs">
                  <Mail className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-foreground">{t('auth_dlg_mode_verify_title')}</h3>
                  <p className="text-xs text-muted-foreground px-1 leading-relaxed">
                    {t('auth_dlg_verify_sent_before')}
                    <span className="font-semibold text-foreground font-mono">{confirmSentEmail || email}</span>
                    {t('auth_dlg_verify_sent_after')}
                  </p>
                </div>

                {/* 独立数字验证码输入方格 */}
                <div className="py-1">
                  <OtpPinInput
                    value={otpCode}
                    onChange={setOtpCode}
                    disabled={isSubmitting}
                    autoFocus
                    length={OTP_LENGTH}
                    onComplete={(code) => void handleVerifySignupOtp(code)}
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] px-1 text-muted-foreground">
                  <button
                    type="button"
                    className="hover:text-foreground text-muted-foreground font-medium flex items-center gap-1 transition-colors"
                    onClick={() => {
                      setAuthMode('register')
                      setOtpCode('')
                      setErrorMessage('')
                    }}
                  >
                    <ArrowLeft className="h-3 w-3" /> {t('auth_dlg_edit_email_or_pwd')}
                  </button>
                  <button
                    type="button"
                    disabled={resendCountdown > 0 || isSubmitting}
                    className="text-primary hover:underline disabled:text-muted-foreground disabled:no-underline font-medium"
                    onClick={handleResendConfirm}
                  >
                    {resendCountdown > 0 ? t('auth_dlg_resend_countdown', { sec: resendCountdown }) : t('auth_dlg_resend_if_not_received')}
                  </button>
                </div>

                <Button
                  size="sm"
                  className="w-full text-xs h-10 font-semibold rounded-xl shadow-md bg-primary text-primary-foreground hover:bg-primary/95 transition-all mt-1"
                  disabled={isSubmitting || otpCode.length < OTP_LENGTH}
                  onClick={() => void handleVerifySignupOtp()}
                >
                  {isSubmitting ? (
                    <QshellLoader size="xs" />
                  ) : (
                    t('auth_dlg_verify_and_register')
                  )}
                </Button>

                <div className="pt-1 space-y-1.5">
                  <button
                    type="button"
                    className="text-[10px] text-muted-foreground hover:text-foreground underline transition-colors block mx-auto"
                    onClick={() => {
                      setAuthMode('login')
                      setEmailLoginType('password')
                      setErrorMessage('')
                      setSuccessMessage(t('auth_dlg_activated_in_browser_msg'))
                    }}
                  >
                    {t('auth_dlg_activated_link_btn')}
                  </button>
                  <p className="text-[10px] text-muted-foreground/80 leading-normal">
                    {t('auth_dlg_verify_spam_tip_before')}
                    <code className="text-primary font-mono text-[10px]">{`{{ .Token }}`}</code>
                  </p>
                </div>
              </div>
            )}

            {/* ══════════════════════════════════════════════════════
                主流程 4: 找回密码 (authMode === 'forgot')
                ══════════════════════════════════════════════════════ */}
            {authMode === 'forgot' && (
              <form onSubmit={handleForgotPassword} className="space-y-3.5 pt-1 text-left">
                <button
                  type="button"
                  className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 mb-1 font-medium transition-colors"
                  onClick={() => {
                    setAuthMode('login')
                    setErrorMessage('')
                    setSuccessMessage('')
                  }}
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> {t('auth_dlg_back_to_pwd_login')}
                </button>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-foreground">{t('auth_dlg_reg_email_label')}</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-3 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      type="email"
                      placeholder="name@company.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-9 text-xs h-9.5 rounded-xl border-border/80 bg-muted/20 hover:bg-muted/40 focus:bg-background"
                      disabled={isSubmitting || !isConfigured}
                      required
                    />
                  </div>
                  <p className="text-[10px] text-muted-foreground pt-0.5">
                    {t('auth_dlg_forgot_hint')}
                  </p>
                </div>

                <Button
                  type="submit"
                  size="sm"
                  className="w-full text-xs h-10 mt-1 font-semibold rounded-xl shadow-md bg-primary text-primary-foreground hover:bg-primary/95 transition-all"
                  disabled={isSubmitting || !isConfigured || resendCountdown > 0}
                >
                  {isSubmitting ? (
                    <QshellLoader size="xs" />
                  ) : resendCountdown > 0 ? (
                    t('auth_dlg_resend_reset_countdown', { sec: resendCountdown })
                  ) : (
                    t('auth_dlg_send_reset_email_btn')
                  )}
                </Button>
              </form>
            )}

            {/* ══════════════════════════════════════════════════════
                折叠抽屉 1: 自定义 Supabase 配置
                ══════════════════════════════════════════════════════ */}
            {showCustomConfig && (
              <div className="p-3.5 rounded-xl border bg-muted/40 space-y-3 text-xs animate-in fade-in duration-150 text-left">
                <div className="flex items-center justify-between">
                  <span className="font-semibold flex items-center gap-1.5 text-xs text-foreground">
                    <Server className="h-3.5 w-3.5 text-primary" /> {t('auth_dlg_custom_node_title')}
                  </span>
                  {isCustomConfig && (
                    <button
                      type="button"
                      className="text-[11px] text-muted-foreground hover:text-foreground underline"
                      onClick={() => {
                        resetToDefaultConfig()
                        setShowCustomConfig(false)
                        toast.success(t('auth_dlg_restored_default_toast'))
                      }}
                    >
                      {t('auth_dlg_restore_default_btn')}
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">Project URL</label>
                    <Input
                      placeholder="https://xyzcompany.supabase.co"
                      value={customUrl}
                      onChange={(e) => setCustomUrl(e.target.value)}
                      className="h-8 text-xs font-mono rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">Anon Public Key</label>
                    <Input
                      type="password"
                      placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                      value={customKey}
                      onChange={(e) => setCustomKey(e.target.value)}
                      className="h-8 text-xs font-mono rounded-lg"
                    />
                  </div>
                </div>
                <Button
                  size="sm"
                  className="w-full h-8 text-xs gap-1 rounded-lg"
                  disabled={isTestingConfig}
                  onClick={handleSaveCustomConfig}
                >
                  {isTestingConfig ? <QshellLoader size="xs" /> : <CheckCircle2 className="h-3 w-3" />}
                  {t('auth_dlg_test_and_save_btn')}
                </Button>
              </div>
            )}

            {/* ══════════════════════════════════════════════════════
                折叠抽屉 2: 跨端浏览器凭据导入
                ══════════════════════════════════════════════════════ */}
            {showImportToken && (
              <div className="p-3.5 rounded-xl border bg-muted/40 space-y-2.5 text-xs animate-in fade-in duration-150 text-left">
                <div className="flex items-center justify-between font-semibold">
                  <span className="flex items-center gap-1.5 text-xs text-foreground">
                    <KeyRound className="h-3.5 w-3.5 text-primary" /> {t('auth_dlg_import_token_title')}
                  </span>
                  <button
                    type="button"
                    className="text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => setShowImportToken(false)}
                  >
                    {t('auth_dlg_collapse_btn')}
                  </button>
                </div>
                <Input
                  placeholder={t('auth_dlg_import_token_ph')}
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  className="text-xs font-mono h-8 rounded-lg"
                />
                <Button
                  size="sm"
                  className="w-full h-8 text-xs rounded-lg"
                  onClick={async () => {
                    if (!tokenInput.trim()) {
                      toast.warning(t('auth_dlg_paste_token_warn'))
                      return
                    }
                    const res = await setSessionFromToken(tokenInput)
                    if (res.error) {
                      toast.error(t('auth_dlg_import_failed_toast', { error: res.error }))
                    } else {
                      toast.success(t('auth_dlg_import_success_toast'))
                      setShowImportToken(false)
                    }
                  }}
                >
                  {t('auth_dlg_confirm_import_btn')}
                </Button>
              </div>
            )}

            {/* 底部安全声明与开发者辅助链接 */}
            <div className="pt-2 border-t border-border/40 flex items-center justify-between text-[10px] text-muted-foreground select-none">
              <span className="flex items-center gap-1 text-emerald-500 font-medium">
                <ShieldCheck className="h-3.5 w-3.5" /> {t('auth_dlg_footer_e2ee')}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="hover:underline hover:text-foreground transition-colors"
                  onClick={async () => {
                    try {
                      const clip = await navigator.clipboard.readText()
                      if (clip && (clip.includes('access_token') || clip.startsWith('ey'))) {
                        setTokenInput(clip)
                      }
                    } catch {
                      /* ignore */
                    }
                    setShowImportToken(!showImportToken)
                  }}
                >
                  {t('auth_dlg_footer_import_token')}
                </button>
                <span>·</span>
                <button
                  type="button"
                  className="hover:underline flex items-center gap-0.5 hover:text-foreground transition-colors"
                  onClick={() => setShowCustomConfig(!showCustomConfig)}
                >
                  {t('auth_dlg_footer_custom_node')} <ChevronRight className="h-2.5 w-2.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
