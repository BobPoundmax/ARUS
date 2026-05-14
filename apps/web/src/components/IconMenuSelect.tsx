import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

export type IconMenuOption = {
  value: string;
  label: string;
  renderLeading?: ReactNode;
};

type Props = {
  value: string;
  options: IconMenuOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  /** id for label association */
  id?: string;
  className?: string;
  "aria-label"?: string;
};

export function IconMenuSelect({
  value,
  options,
  onChange,
  disabled,
  id: idProp,
  className,
  "aria-label": ariaLabel,
}: Props) {
  const autoId = useId();
  const listboxId = `${autoId}-listbox`;
  const buttonId = idProp ?? `${autoId}-trigger`;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? options[0] ?? { value: "", label: "—" };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const el = wrapRef.current;
      if (el && !el.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const onKeyDownButton = useCallback(
    (e: React.KeyboardEvent) => {
      if (disabled) return;
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    },
    [disabled],
  );

  const onKeyDownPanel = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        (document.getElementById(buttonId) as HTMLButtonElement | null)?.focus();
      }
    },
    [buttonId],
  );

  return (
    <div className={`icon-menu ${className ?? ""}`.trim()} ref={wrapRef}>
      <button
        type="button"
        id={buttonId}
        className="icon-menu__trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-label={ariaLabel}
        onClick={() => {
          if (!disabled) setOpen((o) => !o);
        }}
        onKeyDown={onKeyDownButton}
      >
        <span className="icon-menu__trigger-inner">
          {selected?.renderLeading != null ? (
            <span className="icon-menu__leading">{selected.renderLeading}</span>
          ) : null}
          <span className="icon-menu__label">{selected?.label ?? ""}</span>
          <span className="icon-menu__chevron" aria-hidden>
            ▾
          </span>
        </span>
      </button>
      {open ? (
        <div
          id={listboxId}
          className="icon-menu__panel"
          role="listbox"
          tabIndex={-1}
          onKeyDown={onKeyDownPanel}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`icon-menu__option${isSelected ? " icon-menu__option--selected" : ""}`}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                {opt.renderLeading != null ? (
                  <span className="icon-menu__leading">{opt.renderLeading}</span>
                ) : null}
                <span className="icon-menu__option-label">{opt.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
