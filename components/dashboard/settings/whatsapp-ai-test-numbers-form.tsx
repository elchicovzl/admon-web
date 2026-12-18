'use client'

import { useState, useTransition } from 'react'
import { Loader2, Plus, X } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { updateAiTestSettings } from '@/lib/actions/whatsapp.actions'
import type { AiTestSettings } from '@/lib/types/whatsapp.types'

interface WhatsAppAiTestNumbersFormProps {
  initial: AiTestSettings
}

/** "573104445566" → "+57 310 444 5566" for reading; stored and compared as digits. */
function formatNumber(waId: string): string {
  const match = /^(57)(\d{3})(\d{3})(\d{4})$/.exec(waId)
  return match ? `+${match[1]} ${match[2]} ${match[3]} ${match[4]}` : `+${waId}`
}

/**
 * AI test mode (SUPER_ADMIN). While on, the AI only answers the numbers listed here; everyone
 * else is attended by a person, as if the AI were off. On by default. Numbers are normalized by
 * the action (a 10-digit number gets 57).
 */
export function WhatsAppAiTestNumbersForm({ initial }: WhatsAppAiTestNumbersFormProps) {
  const [testMode, setTestMode] = useState(initial.testMode)
  const [numbers, setNumbers] = useState<string[]>(initial.numbers)
  const [draft, setDraft] = useState('')
  const [pending, startTransition] = useTransition()

  const add = () => {
    const value = draft.trim()
    if (!value) return
    setNumbers((current) => (current.includes(value) ? current : [...current, value]))
    setDraft('')
  }

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    const pendingDraft = draft.trim()
    const toSave = pendingDraft && !numbers.includes(pendingDraft) ? [...numbers, pendingDraft] : numbers
    startTransition(async () => {
      const result = await updateAiTestSettings({ testMode, numbers: toSave })
      if (!result.success) {
        toast.error(result.error ?? 'No se pudieron guardar los números de prueba')
        return
      }
      setDraft('')
      // Show what was saved: normalized (57 added) and without duplicates.
      if (result.data) {
        setNumbers(result.data.numbers)
        setTestMode(result.data.testMode)
      }
      toast.success(result.message ?? 'Números de prueba guardados')
    })
  }

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>WhatsApp: números de prueba de la IA</CardTitle>
        <CardDescription>
          Con el modo prueba activo, la IA solo responde a estos números. Todos los demás los atiende una persona,
          como si la IA estuviera apagada. Los cambios aplican desde el siguiente mensaje.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-5">
          <div className="flex items-center justify-between gap-4 rounded-md border px-3 py-2">
            <div className="space-y-0.5">
              <Label htmlFor="ai-test-mode">Solo números de prueba</Label>
              <p className="text-xs text-muted-foreground">
                {testMode
                  ? 'La IA no responde a clientes reales.'
                  : 'Atención: con la IA encendida, responde a todos los números.'}
              </p>
            </div>
            <Switch id="ai-test-mode" checked={testMode} onCheckedChange={setTestMode} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="ai-test-number">Números de prueba</Label>
            <div className="flex gap-2">
              <Input
                id="ai-test-number"
                inputMode="tel"
                placeholder="+57 310 444 5566"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    add()
                  }
                }}
              />
              <Button type="button" variant="outline" onClick={add} aria-label="Agregar número">
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            {numbers.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Sin números: con el modo prueba activo, la IA no responde a nadie.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {numbers.map((number) => (
                  <Badge key={number} variant="secondary" className="gap-1 pr-1">
                    {/^\d+$/.test(number) ? formatNumber(number) : number}
                    <button
                      type="button"
                      className="rounded-sm p-0.5 hover:bg-muted-foreground/20"
                      aria-label={`Quitar ${number}`}
                      onClick={() => setNumbers((current) => current.filter((item) => item !== number))}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            La IA además tiene que estar encendida (interruptor de la bandeja y variable del servidor). Si el número ya
            tiene una conversación atendida por una persona, pásela a la IA desde la bandeja o ciérrela: al escribir de
            nuevo se reabre con la IA.
          </p>

          <Button type="submit" disabled={pending}>
            {pending && <Loader2 className="h-4 w-4 animate-spin" />}
            Guardar
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
