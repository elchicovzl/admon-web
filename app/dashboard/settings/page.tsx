import { Metadata } from 'next'
import { auth } from '@/lib/auth/auth'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { UserRole } from '@prisma/client'
import { ProfileSettingsForm } from '@/components/dashboard/profile-settings-form'
import { ConfiguracionEmpresaForm } from '@/components/dashboard/configuracion-empresa-form'
import { getConfiguracionEmpresa } from '@/lib/actions/configuracion-empresa.actions'
import { WhatsAppAiLimitsForm } from '@/components/dashboard/settings/whatsapp-ai-limits-form'
import { getAiLimitSettings, getAiTestSettings } from '@/lib/actions/whatsapp.actions'
import { WhatsAppAiTestNumbersForm } from '@/components/dashboard/settings/whatsapp-ai-test-numbers-form'
import { WhatsAppCoexistenceCard } from '@/components/dashboard/settings/whatsapp-coexistence-card'
import { getCoexistenceOnboarding } from '@/lib/actions/whatsapp-coexistence.actions'

export const metadata: Metadata = {
  title: 'Configuración | Dashboard',
  description: 'Configuración de tu cuenta',
}

export default async function SettingsPage() {
  const session = await auth()

  if (!session?.user) {
    return null
  }

  const esSuperAdmin = session.user.role === UserRole.SUPER_ADMIN
  // A failed read must not look like "never configured": the form is only
  // rendered when the read succeeded, otherwise the error is shown instead.
  const lecturaEmpresa = esSuperAdmin ? await getConfiguracionEmpresa() : null
  const configuracionEmpresa = lecturaEmpresa?.success ? lecturaEmpresa.data : null
  const errorEmpresa =
    lecturaEmpresa && !lecturaEmpresa.success
      ? lecturaEmpresa.error ?? 'No se pudo leer la configuración de la empresa'
      : null
  // The action re-checks SUPER_ADMIN against the database; a failed read shows the error.
  const lecturaLimitesIa = esSuperAdmin ? await getAiLimitSettings() : null
  const lecturaPruebasIa = esSuperAdmin ? await getAiTestSettings() : null
  const lecturaCoexistencia = esSuperAdmin ? await getCoexistenceOnboarding() : null

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Configuración</h1>
        <p className="text-muted-foreground">
          Administra tu cuenta y preferencias
        </p>
      </div>

      <ProfileSettingsForm
        user={{
          name: session.user.name ?? null,
          email: session.user.email!,
          image: session.user.image ?? null,
          role: session.user.role,
        }}
      />

      {errorEmpresa && (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertTitle>Datos de la empresa</AlertTitle>
          <AlertDescription>{errorEmpresa}</AlertDescription>
        </Alert>
      )}

      {esSuperAdmin && !errorEmpresa && (
        <ConfiguracionEmpresaForm
          initialValues={{
            razonSocial: configuracionEmpresa?.razonSocial ?? '',
            nit: configuracionEmpresa?.nit ?? '',
            direccion: configuracionEmpresa?.direccion ?? '',
            ciudad: configuracionEmpresa?.ciudad ?? '',
            telefono: configuracionEmpresa?.telefono ?? '',
            email: configuracionEmpresa?.email ?? '',
          }}
        />
      )}

      {lecturaCoexistencia?.success && lecturaCoexistencia.data && (
        <WhatsAppCoexistenceCard state={lecturaCoexistencia.data} />
      )}
      {lecturaCoexistencia && !lecturaCoexistencia.success && (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertTitle>WhatsApp: conectar número</AlertTitle>
          <AlertDescription>{lecturaCoexistencia.error ?? 'No se pudo leer el estado de la conexión'}</AlertDescription>
        </Alert>
      )}

      {lecturaPruebasIa?.success && lecturaPruebasIa.data && (
        <WhatsAppAiTestNumbersForm initial={lecturaPruebasIa.data} />
      )}
      {lecturaPruebasIa && !lecturaPruebasIa.success && (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertTitle>WhatsApp: números de prueba de la IA</AlertTitle>
          <AlertDescription>{lecturaPruebasIa.error ?? 'No se pudieron leer los números de prueba'}</AlertDescription>
        </Alert>
      )}

      {lecturaLimitesIa?.success && lecturaLimitesIa.data && (
        <WhatsAppAiLimitsForm initial={lecturaLimitesIa.data} />
      )}
      {lecturaLimitesIa && !lecturaLimitesIa.success && (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertTitle>WhatsApp: límites de la IA</AlertTitle>
          <AlertDescription>{lecturaLimitesIa.error ?? 'No se pudieron leer los límites de la IA'}</AlertDescription>
        </Alert>
      )}

      <Card className="max-w-2xl">
        <CardHeader>
          <CardTitle>Preferencias</CardTitle>
          <CardDescription>
            Personaliza tu experiencia en el dashboard
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            <div className="rounded-lg border p-4">
              <h4 className="text-sm font-medium">Tema</h4>
              <p className="text-sm text-muted-foreground mt-1">
                Selecciona el tema de la interfaz (claro, oscuro o automático)
              </p>
              <p className="text-xs text-muted-foreground mt-2">
                Funcionalidad próximamente disponible
              </p>
            </div>

            <div className="rounded-lg border p-4">
              <h4 className="text-sm font-medium">Notificaciones</h4>
              <p className="text-sm text-muted-foreground mt-1">
                Configura cómo y cuándo deseas recibir notificaciones
              </p>
              <p className="text-xs text-muted-foreground mt-2">
                Funcionalidad próximamente disponible
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
