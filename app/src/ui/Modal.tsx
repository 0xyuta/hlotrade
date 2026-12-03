import { useEffect, useRef, type ReactNode } from "react";

/**
 * Accessible dialog with sticky header, scrollable middle body, and optional sticky footer
 * so headers and primary actions never clip on laptop or mobile viewports.
 */
export function Modal({
  title,
  onClose,
  children,
  headerExtra,
  footer,
  className,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose; // a fresh onClose each render must not re-run the focus effect

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key === "Tab" && box.current) {
        const items = [...box.current.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])")];
        if (items.length === 0) return e.preventDefault();
        const first = items[0], last = items[items.length - 1];
        const at = document.activeElement;
        if (e.shiftKey && (at === first || at === box.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, []);

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={className ? `modal ${className}` : "modal"}
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div className="modal-h">
            <h2>{title}</h2>
            <button type="button" className="btn small modal-close" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
          {headerExtra}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
