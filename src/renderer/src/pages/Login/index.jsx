import { Controller, useForm } from "react-hook-form";
import { useNavigate } from "react-router-dom";
import * as yup from 'yup'
import { yupResolver } from '@hookform/resolvers/yup'
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from '@mui/material/IconButton'
import KitIcon from "../../../../kit/components/KitIcon/KitIcon";
import { useState } from "react";
import KitButton from "../../../../kit/components/KitButton/KitButton";
import KitTextField from "../../../../kit/components/KitTextField/KitTextField";
import { useSWRLogin } from "../../../../kit/hooks/data/auth";
import { toast } from "react-toastify";
import storage from '../../../../kit/hooks/data/services/storage'
import { applyAxiosBaseUrl } from "../../../../kit/hooks/data/services/axiosService";
import { Role } from "../../../../kit/configs/general";
import Logo from "../../../../../resources/allrounder_logo.png";
import {
  API_MODE_LIVE,
  API_MODE_LOCAL,
  DEFAULT_LOCAL_API_BASE,
  clearApiSyncMarkers,
  getStoredApiMode,
  getStoredLocalApiBase,
  normalizeApiBase,
  saveApiEnvironment,
} from "../../../../kit/utils/apiEnvironment";

const DEFAULT_VALUE_LOGIN = {
  email: '',
  password: ''
}

const loginSchema = yup.object().shape({
  email: yup
    .string()
    .trim()
    .test('email-or-login-id', 'Enter valid email or user ID!', (value) =>
      !value || !value.includes('@') || yup.string().email().isValidSync(value)
    )
    .required('Email / User ID is a required field!'),
  password: yup
    .string()
    .required('password is a required field'),
})

export default function Login() {
  const navigate = useNavigate();
  const [isPasswordShown, setIsPasswordShown] = useState(false)
  const [loginErrorMessage, setLoginErrorMessage] = useState('')
  const [apiMode, setApiMode] = useState(() => getStoredApiMode())
  const [localApiBase, setLocalApiBase] = useState(() => getStoredLocalApiBase())
  const [draftMode, setDraftMode] = useState(() => getStoredApiMode())
  const [draftLocalBase, setDraftLocalBase] = useState(() => getStoredLocalApiBase())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [isSwitchingEnv, setIsSwitchingEnv] = useState(false)

  const { create: onLoginAccount } = useSWRLogin()

  const {
    control,
    handleSubmit,
    formState: { errors }
  } = useForm({
    defaultValues: DEFAULT_VALUE_LOGIN,
    mode: 'all',
    resolver: yupResolver(loginSchema)
  })

  const handleClickShowPassword = () => setIsPasswordShown(show => !show)

  const openSettings = () => {
    setDraftMode(apiMode)
    setDraftLocalBase(localApiBase)
    setSettingsOpen(true)
  }

  const saveSettings = () => {
    const nextLocal = normalizeApiBase(draftLocalBase)
    setApiMode(draftMode)
    setLocalApiBase(nextLocal)
    setSettingsOpen(false)
  }

  const applyEnvironmentBeforeLogin = async () => {
    const previousMode = getStoredApiMode()
    const previousLocal = getStoredLocalApiBase()
    const nextLocal = normalizeApiBase(localApiBase)
    const envChanged =
      previousMode !== apiMode ||
      (apiMode === API_MODE_LOCAL && previousLocal !== nextLocal)

    const changed = saveApiEnvironment({
      mode: apiMode,
      localBase: apiMode === API_MODE_LOCAL ? nextLocal : undefined,
    })
    applyAxiosBaseUrl()

    if (!envChanged && !changed) return

    setIsSwitchingEnv(true)
    try {
      if (window.api?.clearLocalDataExceptBills) {
        await window.api.clearLocalDataExceptBills()
      }
      clearApiSyncMarkers()
      storage.removeItem("token")
      storage.removeItem("userData")
      toast.info(
        apiMode === API_MODE_LOCAL
          ? "Switched to Local. Local product data cleared."
          : "Switched to Live. Local product data cleared."
      )
    } catch (error) {
      toast.error(error?.message || "Could not clear local data after server change.")
      throw error
    } finally {
      setIsSwitchingEnv(false)
    }
  }

  const onSubmit = async (data) => {
    setLoginErrorMessage('')
    try {
      await applyEnvironmentBeforeLogin()

      const loginDetail = await onLoginAccount(data)
      const role = String(loginDetail?.data?.role || "").toLowerCase()

      if (role === Role.ADMIN.toLowerCase()) {
        storage.removeItem("token")
        storage.removeItem("userData")
        toast.error("Admin access is not allowed here. Please use the separate admin portal.")
        return
      }

      storage.setItem("token", loginDetail?.data?.token)
      storage.setItem("userData", loginDetail?.data)

      if (role === Role.MANAGER) {
        navigate("/manager-collect")
        return
      }

      if (loginDetail?.data?.token) {
        navigate("/dashboard")
        return
      }
    } catch (error) {
      const message =
        typeof error === 'string'
          ? error
          : error?.message || error?.detail
      setLoginErrorMessage(
        typeof message === 'string' && message.trim()
          ? message
          : 'Unable to connect to the login server. Check your connection and try again.'
      )
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col gap-4 items-center justify-center bg-header-background">
      <IconButton
        type="button"
        aria-label="Server settings"
        title="Server settings"
        onClick={openSettings}
        className="!absolute !right-4 !top-4 !bg-white !shadow-md"
      >
        <KitIcon icon="tabler:settings" className="text-third-700" />
      </IconButton>

      <img src={Logo} alt='logo' className="h-16" />
      <div className="w-[380px] rounded-2xl bg-third-50 p-8 shadow-card">
        <h1 className="text-center text-3xl font-bold">Login</h1>

        <p className="mt-2 mb-8 text-center text-third-500">
          Sign in to continue
        </p>

        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4">
          {loginErrorMessage && (
            <p role="alert" className="text-sm text-red-600">
              {loginErrorMessage}
            </p>
          )}
          <Controller
            name='email'
            control={control}
            render={({ field: { value, onChange } }) => (
              <KitTextField
                autoFocus
                fullWidth
                required
                size='small'
                label='Email / User ID'
                placeholderFontSize={14}
                value={value}
                onChange={onChange}
                placeholder='Email or User ID (SVSALES01)'
                error={Boolean(errors.email)}
                helperText={errors.email?.message ? String(errors.email.message) : undefined}
              />
            )}
          />
          <Controller
            name='password'
            control={control}
            render={({ field: { value, onChange } }) => (
              <KitTextField
                fullWidth
                required
                label='Password'
                placeholder='*******'
                size='small'
                value={value}
                onChange={onChange}
                error={Boolean(errors.password)}
                helperText={errors.password?.message ? String(errors.password.message) : undefined}
                type={isPasswordShown ? 'text' : 'password'}
                endIcon={
                  <IconButton edge='end' onClick={handleClickShowPassword} onMouseDown={e => e.preventDefault()}>
                    <KitIcon icon={isPasswordShown ? 'tabler:eye-off' : 'tabler:eye'} />
                  </IconButton>
                }
              />
            )}
          />

          <KitButton
            type="submit"
            className="w-full"
            variant='contained'
            disabled={isSwitchingEnv}
          >
            {isSwitchingEnv ? "Please wait…" : "Login"}
          </KitButton>
        </form>
      </div>

      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle className="!pb-1 !font-semibold">
          Server settings
          <IconButton
            type="button"
            aria-label="Close"
            onClick={() => setSettingsOpen(false)}
            className="!absolute !right-2 !top-2"
          >
            <KitIcon icon="tabler:x" />
          </IconButton>
        </DialogTitle>
        <DialogContent className="!pt-2">
          <div className="flex gap-2">
            <button
              type="button"
              className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold ${
                draftMode === API_MODE_LOCAL
                  ? "bg-primary text-white"
                  : "bg-third-100 text-third-700"
              }`}
              onClick={() => setDraftMode(API_MODE_LOCAL)}
            >
              Local
            </button>
            <button
              type="button"
              className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold ${
                draftMode === API_MODE_LIVE
                  ? "bg-primary text-white"
                  : "bg-third-100 text-third-700"
              }`}
              onClick={() => setDraftMode(API_MODE_LIVE)}
            >
              Live
            </button>
          </div>

          {draftMode === API_MODE_LOCAL ? (
            <div className="mt-4">
              <KitTextField
                fullWidth
                size="small"
                label="Server IP"
                placeholder="192.168.1.35"
                value={draftLocalBase}
                onChange={(event) => setDraftLocalBase(event.target.value)}
                helperText={`Default ${DEFAULT_LOCAL_API_BASE.replace(/^https?:\/\//, "").replace(/\/api$/, "")}`}
              />
            </div>
          ) : (
            <p className="mt-3 text-sm text-third-500">
              Connects to the cloud server.
            </p>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <KitButton type="button" variant="outlined" onClick={() => setSettingsOpen(false)}>
              Cancel
            </KitButton>
            <KitButton type="button" variant="contained" onClick={saveSettings}>
              Save
            </KitButton>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
