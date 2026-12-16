'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import Script from 'next/script'
import { useRouter } from 'next/navigation'
import { CheckCircle2, Loader2, Smartphone } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  completeCoexistenceOnboarding,
  requestCoexistenceDataSync,
} from '@/lib/actions/whatsapp-coexistence.actions'
import type { CoexistenceState } from '@/lib/whatsapp/coexistence-onboarding'
import { parseEmbeddedSignupMessage } from '@/lib/whatsapp/embedded-signup-message'

interface FacebookSdk {
  init(params: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void
  login(
    callback: (response: { authResponse?: { code?: string } | null }) => void,
    options: Record<string, unknown>
  ): void
}

declare global {
  interface Window {
    FB?: FacebookSdk
    fbAsyncInit?: () => void
  }
}

const dateFormat = new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/Bogota',
})

const formatDate = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : '—')

type Session = { wabaId: string; phoneNumberId?: string; businessId?: string }

/** Meta's finish message normally arrives within seconds of the code; the code itself lasts 5 minutes. */
const FINISH_TIMEOUT_MS = 60_000

/**
 * Connects the company's current WhatsApp Business app number to the Cloud API (Coexistence)
 * with Meta Embedded Signup, then requests the one-shot contact and history syncs (SUPER_ADMIN).
 * The signup finishes when both halves arrived: the code from FB.login and the WABA id from
 * the session-logging message. The server does the rest; no token ever reaches the browser.
 */
export function WhatsAppCoexistenceCard({ state }: { state: CoexistenceState }) {
  const router = useRouter()
  const [sdkReady, setSdkReady] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [pending, startTransition] = useTransition()
  const code = useRef<string | null>(null)
  const session = useRef<Session | null>(null)
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearPending = useCallback(() => {
    if (timeout.current) clearTimeout(timeout.current)
    timeout.current = null
    code.current = null
    session.current = null
  }, [])

  const stop = useCallback(
    (message?: string) => {
      clearPending()
      setConnecting(false)
      if (message) toast.error(message)
    },
    [clearPending]
  )

  const configured = state.missingConfig.length === 0 && state.appId && state.configId
  const onboarded = state.onboardedAt !== null
  const serverReady = state.whatsappEnabled && state.serverPhoneNumberId === state.phoneNumberId

  const finish = useCallback(() => {
    if (!code.current || !session.current) return
    const input = { code: code.current, ...session.current }
    clearPending()
    startTransition(async () => {
      try {
        const result = await completeCoexistenceOnboarding(input)
        if (!result.success) {
          toast.error(result.error ?? 'No se pudo completar la conexión')
          return
        }
        toast.success('Número conectado con Coexistence')
        router.refresh()
      } catch {
        toast.error('No se pudo contactar al servidor. Revise la conexión e intente de nuevo.')
      } finally {
        setConnecting(false)
      }
    })
  }, [router, clearPending])

  useEffect(() => {
    if (!state.appId) return
    window.fbAsyncInit = () => {
      window.FB?.init({ appId: state.appId!, autoLogAppEvents: true, xfbml: true, version: state.graphVersion })
      setSdkReady(true)
    }
    if (window.FB) window.fbAsyncInit()

    const onMessage = (event: MessageEvent) => {
      const message = parseEmbeddedSignupMessage(event.origin, event.data)
      if (!message) return
      if (message.kind === 'finish') {
        session.current = { wabaId: message.wabaId, phoneNumberId: message.phoneNumberId, businessId: message.businessId }
        finish()
      } else if (message.kind === 'cancel') {
        stop()
        toast.info('Conexión cancelada en Meta')
      } else {
        stop(message.message)
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      if (timeout.current) clearTimeout(timeout.current)
    }
  }, [state.appId, state.graphVersion, finish, stop])

  const connect = () => {
    if (!window.FB || !state.configId) return
    clearPending()
    setConnecting(true)
    window.FB.login(
      (response) => {
        const value = response.authResponse?.code
        if (!value) {
          stop()
          return
        }
        code.current = value
        // The code alone is not enough: Meta must also post the finish message with the account id.
        timeout.current = setTimeout(
          () => stop('Meta no confirmó la conexión. Si el número quedó conectado, vuelva a intentarlo; si no, revise el registro en Meta.'),
          FINISH_TIMEOUT_MS
        )
        finish()
      },
      {
        config_id: state.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
      }
    )
  }

  const sync = (kind: 'contacts' | 'history') => {
    startTransition(async () => {
      const result = await requestCoexistenceDataSync({ kind })
      if (!result.success) {
        toast.error(result.error ?? 'No se pudo solicitar la sincronización')
        return
      }
      toast.success(kind === 'contacts' ? 'Sincronización de contactos solicitada' : 'Sincronización de historial solicitada')
      router.refresh()
    })
  }

  const syncDisabled = (requestedAt: string | null) => pending || !state.syncWindowOpen || !serverReady || requestedAt !== null
  const historyBlockedByAi = state.aiActive && state.historySyncRequestedAt === null

  return (
    <Card className="max-w-2xl">
      {state.appId && (
        <Script
          src="https://connect.facebook.net/en_US/sdk.js"
          strategy="afterInteractive"
          crossOrigin="anonymous"
        />
      )}
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="size-5" aria-hidden />
          WhatsApp: conectar número actual (Coexistence)
        </CardTitle>
        <CardDescription>
          Conecta el número que hoy se usa en la app WhatsApp Business del celular. El celular sigue funcionando igual
          y los mensajes también se ven en la bandeja del dashboard.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {state.missingConfig.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>Falta configuración en el servidor</AlertTitle>
            <AlertDescription>Defina en Dokploy: {state.missingConfig.join(', ')}.</AlertDescription>
          </Alert>
        )}

        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>La app de Meta debe estar aprobada como Tech Provider (revisión de la aplicación).</li>
          <li>La app WhatsApp Business del celular debe estar en la versión 2.24.17 o superior.</li>
          <li>Tenga el celular a mano: Meta muestra un código que se confirma desde la app.</li>
        </ul>

        {!onboarded && (
          <Button onClick={connect} disabled={!configured || !sdkReady || connecting || pending}>
            {(connecting || pending) && <Loader2 className="size-4 animate-spin" />}
            Conectar número actual
          </Button>
        )}

        {onboarded && (
          <div className="space-y-4">
            <div className="rounded-lg border p-4">
              <p className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="size-4 text-green-600" aria-hidden />
                Número conectado el {formatDate(state.onboardedAt)}
              </p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">WHATSAPP_WABA_ID</dt>
                <dd className="font-mono">{state.wabaId}</dd>
                <dt className="text-muted-foreground">WHATSAPP_PHONE_NUMBER_ID</dt>
                <dd className="font-mono">{state.phoneNumberId}</dd>
              </dl>
            </div>

            {!serverReady && (
              <Alert>
                <AlertTitle>Antes de sincronizar</AlertTitle>
                <AlertDescription>
                  En Dokploy ponga estos dos valores, junto con WHATSAPP_ENABLED=true, y redespliegue. Después vuelva a
                  esta página.
                </AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              <p className="font-medium">Sincronización (una sola vez, hasta el {formatDate(state.syncDeadline)})</p>
              {!state.syncWindowOpen && (
                <p className="text-destructive">
                  Pasó el plazo de 24 horas. Para sincronizar hay que desconectar el número desde la app y volver a conectarlo.
                </p>
              )}
              {historyBlockedByAi && (
                <Alert>
                  <AlertTitle>La IA está encendida</AlertTitle>
                  <AlertDescription>
                    Apáguela antes de sincronizar el historial con el interruptor de IA de la{' '}
                    <Link href="/dashboard/whatsapp" className="font-medium underline">
                      Bandeja de WhatsApp
                    </Link>
                    . No requiere redesplegar; después vuelva a esta página.
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => sync('contacts')} disabled={syncDisabled(state.contactsSyncRequestedAt)}>
                  {state.contactsSyncRequestedAt ? `Contactos solicitados (${formatDate(state.contactsSyncRequestedAt)})` : 'Sincronizar contactos'}
                </Button>
                <Button variant="outline" onClick={() => sync('history')} disabled={syncDisabled(state.historySyncRequestedAt) || historyBlockedByAi}>
                  {state.historySyncRequestedAt ? `Historial solicitado (${formatDate(state.historySyncRequestedAt)})` : 'Sincronizar historial (6 meses)'}
                </Button>
              </div>
              <p className="text-muted-foreground">
                Primero los contactos, después el historial. El historial entra a la bandeja sin activar la IA ni notificaciones.
              </p>
            </div>

            <Button variant="ghost" size="sm" onClick={connect} disabled={!configured || !sdkReady || connecting || pending}>
              Volver a conectar
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
