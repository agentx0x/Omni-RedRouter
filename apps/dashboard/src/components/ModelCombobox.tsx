import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import type { ProviderItem } from '../lib/api';

export interface ComboboxOption {
  value: string;
  label?: string;
  group?: string;
  badge?: string;
}

/**
 * Merges a provider's staticModels and live-fetched discoveredModels into a
 * deduplicated list (stripping redundant "<providerId>/" prefixes).
 */
export function getProviderMergedModels(
  provider: ProviderItem | undefined
): Array<{ id: string; name?: string; discovered?: boolean }> {
  if (!provider) return [];
  const pid = provider.manifest.id;
  const stripPrefix = (raw: string) => (raw.startsWith(`${pid}/`) ? raw.slice(pid.length + 1) : raw);
  const byId = new Map<string, { id: string; name?: string; discovered?: boolean }>();

  for (const m of provider.staticModels ?? []) {
    const id = stripPrefix(m.id);
    if (!id) continue;
    byId.set(id, { id, name: m.name && m.name !== id ? m.name : undefined });
  }
  for (const m of provider.discoveredModels ?? []) {
    const id = stripPrefix(m.id);
    if (!id) continue;
    const prev = byId.get(id);
    byId.set(id, {
      id,
      name: prev?.name ?? (m.name && m.name !== id ? m.name : undefined),
      discovered: true,
    });
  }
  return Array.from(byId.values());
}

export function ModelCombobox({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select or type a model...',
  emptyMessage = 'No matching models — keep typing to use a custom ID',
  className = '',
  inputClassName = '',
  clearable = false,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  emptyMessage?: string;
  className?: string;
  inputClassName?: string;
  clearable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filtering, setFiltering] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setFiltering(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const filtered = useMemo(() => {
    const q = filtering ? query.trim().toLowerCase() : '';
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.value.toLowerCase().includes(q) ||
        (opt.label && opt.label.toLowerCase().includes(q)) ||
        (opt.group && opt.group.toLowerCase().includes(q))
    );
  }, [options, filtering, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, ComboboxOption[]>();
    for (const opt of filtered) {
      const g = opt.group ?? '';
      const arr = map.get(g) ?? [];
      arr.push(opt);
      map.set(g, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  useEffect(() => {
    setActiveIndex(0);
  }, [filtered.length, open]);

  const selectOption = (opt: ComboboxOption) => {
    onChange(opt.value);
    setOpen(false);
    setFiltering(false);
    setQuery('');
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          value={value}
          onFocus={() => {
            setOpen(true);
            setFiltering(false);
            setQuery('');
          }}
          onChange={(e) => {
            const next = e.target.value;
            onChange(next);
            setQuery(next);
            setFiltering(true);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!open) {
                setOpen(true);
                setFiltering(false);
              } else if (filtered.length > 0) {
                setActiveIndex((i) => (i + 1) % filtered.length);
              }
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (open && filtered.length > 0) {
                setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
              }
            } else if (e.key === 'Enter' && open && filtered[activeIndex]) {
              e.preventDefault();
              selectOption(filtered[activeIndex]!);
            } else if (e.key === 'Escape') {
              setOpen(false);
              setFiltering(false);
              setQuery('');
            }
          }}
          placeholder={placeholder}
          className={`w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-3 ${
            clearable && value ? 'pr-14' : 'pr-8'
          } font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60 ${inputClassName}`}
        />

        <div className="absolute right-1.5 flex items-center gap-0.5">
          {clearable && value && (
            <button
              type="button"
              tabIndex={-1}
              aria-label="Clear selection"
              onClick={() => {
                onChange('');
                setQuery('');
                setFiltering(false);
                setOpen(true);
                inputRef.current?.focus();
              }}
              className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            aria-label="Toggle options"
            onClick={() => {
              const next = !open;
              setOpen(next);
              setFiltering(false);
              setQuery('');
              if (next) inputRef.current?.focus();
            }}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 z-50 mt-1 max-h-64 overflow-y-auto rounded-lg border border-zinc-700/90 bg-zinc-950 py-1 shadow-xl"
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-2.5 text-[11px] text-zinc-500">{emptyMessage}</div>
          ) : (
            (() => {
              let flatIdx = -1;
              return grouped.map(([groupName, items]) => (
                <div key={groupName || '__default'}>
                  {groupName && (
                    <div className="sticky top-0 z-10 bg-zinc-950/95 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      {groupName}
                    </div>
                  )}
                  {items.map((opt) => {
                    flatIdx += 1;
                    const idx = flatIdx;
                    const isSelected = opt.value === value;
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={`${groupName}::${opt.value}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          selectOption(opt);
                        }}
                        className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                          isActive
                            ? 'bg-red-500/15 text-zinc-50'
                            : isSelected
                              ? 'bg-zinc-900 text-zinc-100'
                              : 'text-zinc-300 hover:bg-zinc-900/80'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[11.5px]">{opt.value}</div>
                          {opt.label && opt.label !== opt.value && (
                            <div className="truncate text-[10.5px] text-zinc-500">{opt.label}</div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {opt.badge && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                              {opt.badge}
                            </span>
                          )}
                          {isSelected && <Check className="h-3.5 w-3.5 text-red-400" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ));
            })()
          )}
        </div>
      )}
    </div>
  );
}
