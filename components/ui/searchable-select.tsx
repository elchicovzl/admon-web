'use client'

import * as React from 'react'
import { Check, ChevronsUpDown, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { normalizeForSearch } from '@/lib/utils/normalize-for-search'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export interface SearchableSelectOption {
  value: string
  label: string
}

interface SearchableSelectProps {
  options: SearchableSelectOption[]
  value: string | null
  onValueChange: (value: string | null) => void
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  className?: string
}

export function SearchableSelect({
  options,
  value,
  onValueChange,
  placeholder = 'Seleccionar...',
  searchPlaceholder = 'Buscar...',
  disabled = false,
  className,
}: SearchableSelectProps) {
  const [open, setOpen] = React.useState(false)
  const [search, setSearch] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)

  const filtered = React.useMemo(() => {
    if (!search) return options
    const query = normalizeForSearch(search)
    return options.filter((opt) => normalizeForSearch(opt.label).includes(query))
  }, [options, search])

  const selectedLabel = React.useMemo(() => {
    if (!value) return null
    return options.find((opt) => opt.value === value)?.label ?? null
  }, [options, value])

  React.useEffect(() => {
    if (open) {
      setSearch('')
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            'w-full justify-between font-normal',
            !value && 'text-muted-foreground',
            className
          )}
        >
          <span className="truncate">
            {selectedLabel ?? placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-full p-0"
        style={{ width: 'var(--radix-popover-trigger-width)' }}
      >
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Search className="h-4 w-4 shrink-0 opacity-50" />
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            /**
             * Enter elige la primera coincidencia.
             *
             * Si alguien escribe "burbuja" y ve una sola opción, apretar Enter
             * y que no pase nada es el tipo de detalle que hace que la gente
             * deje de usar el buscador.
             */
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filtered.length > 0) {
                // El popover puede vivir dentro de un <form>: sin esto, Enter
                // lo envía.
                e.preventDefault()
                onValueChange(filtered[0].value)
                setOpen(false)
              }
            }}
            placeholder={searchPlaceholder}
            className="flex h-8 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div
          /**
           * Scroll a mano con la rueda.
           *
           * Radix Dialog bloquea el scroll del fondo con react-remove-scroll,
           * que escucha `wheel` en document con capture y hace preventDefault
           * sobre todo lo que no esté dentro del contenido del diálogo. Este
           * popover se renderiza en un portal —fuera del diálogo—, así que la
           * rueda dejaba de funcionar y solo se podía arrastrar la barrita.
           *
           * No se arregla sacando el portal: DialogContent se centra con
           * `translate-x-[-50%]`, y un transform convierte al diálogo en bloque
           * contenedor de los `position: fixed`, con lo cual el popover
           * quedaría mal ubicado.
           *
           * react-remove-scroll solo llama preventDefault, nunca
           * stopPropagation, así que el evento igual llega hasta acá: alcanza
           * con mover scrollTop a mano. El navegador ya recorta el valor en los
           * extremos.
           */
          onWheel={(e) => {
            e.currentTarget.scrollTop += e.deltaY
          }}
          className="max-h-[200px] overflow-y-auto p-1 [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border"
        >
          {filtered.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Sin resultados
            </p>
          ) : (
            filtered.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onValueChange(opt.value)
                  setOpen(false)
                }}
                className={cn(
                  'relative flex w-full cursor-pointer items-center rounded-sm px-2 py-1.5 text-sm outline-none hover:bg-accent hover:text-accent-foreground',
                  value === opt.value && 'bg-accent'
                )}
              >
                <Check
                  className={cn(
                    'mr-2 h-4 w-4 shrink-0',
                    value === opt.value ? 'opacity-100' : 'opacity-0'
                  )}
                />
                <span className="truncate">{opt.label}</span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
