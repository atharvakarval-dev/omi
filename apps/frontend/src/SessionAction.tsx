import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  action?: "start" | "stop";
};

export function SessionAction({ action = "start", children, ...props }: Props) {
  return (
    <button
      type="button"
      {...props}
      className={`button sessionAction ${action === "start" ? "primary" : "stopSession"}`}
    >
      <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        {action === "start" ? (
          <path d="M6.75 4.75a.75.75 0 0 0-1.15.64v9.22a.75.75 0 0 0 1.15.64l7.38-4.61a.75.75 0 0 0 0-1.28Z" />
        ) : (
          <rect x="5" y="5" width="10" height="10" rx="2" />
        )}
      </svg>
      <span>{children}</span>
    </button>
  );
}
