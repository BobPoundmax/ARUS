import { Link } from "react-router-dom";
import type { Toast } from "./activityTypes";

type ToastHostProps = {
  toasts: Toast[];
  onDismiss: (id: string) => void;
};

export function ToastHost({ toasts, onDismiss }: ToastHostProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="arus-toast-host" aria-live="polite">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`arus-toast arus-toast-${toast.kind}`}
          role="status"
        >
          <span className="arus-toast-message">{toast.message}</span>
          <div className="arus-toast-actions">
            {toast.linkTo && toast.linkLabel ? (
              <Link className="arus-toast-link" to={toast.linkTo}>
                {toast.linkLabel}
              </Link>
            ) : null}
            <button type="button" className="arus-toast-dismiss" onClick={() => onDismiss(toast.id)}>
              ×
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
