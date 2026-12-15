/** Promise-based in-app confirmation (#1, replaces window.confirm).
 * `confirmAsync(message)` shows the mounted <ConfirmDialog/> and resolves
 * true/false from its buttons. Only one confirmation is shown at a time;
 * a second request resolves the first as cancelled. */

type Resolver = (value: boolean) => void;

let pending: Resolver | null = null;

export interface ConfirmRequest {
  id: number;
  message: string;
}

export function confirmAsync(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    pending?.(false);
    pending = resolve;
    window.dispatchEvent(new CustomEvent<ConfirmRequest>("wb:confirm", { detail: { id: Date.now(), message } }));
  });
}

export function resolveConfirm(value: boolean): void {
  pending?.(value);
  pending = null;
}
