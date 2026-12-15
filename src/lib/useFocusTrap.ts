import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Focus trap for modal dialogs (#29): while active, Tab/Shift+Tab cycle
 * within the container, focus is pulled inside if it escapes, and the
 * previously focused element is restored on cleanup (unmount/close).
 * Initial focus is left to the component's own autoFocus; if nothing is
 * focused inside, the first focusable element receives it.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean) {
  // Capture the pre-open focused element during render, before React
  // applies any autoFocus inside the dialog (passive effects would
  // already see the in-dialog element and restore would be lost).
  const restoreTargetRef = useRef<Element | null>(null);
  const wasActiveRef = useRef(false);
  if (active && !wasActiveRef.current) {
    restoreTargetRef.current = document.activeElement;
  }
  wasActiveRef.current = active;
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const focusables = () =>
      [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (n) => n.offsetParent !== null || n === document.activeElement,
      );
    if (!el.contains(document.activeElement)) {
      (el.querySelector<HTMLElement>("[autofocus]") ?? focusables()[0])?.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const activeEl = document.activeElement;
      if (!el.contains(activeEl)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && activeEl === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const target = restoreTargetRef.current as HTMLElement | null;
      if (target && document.contains(target)) {
        target.focus();
      }
    };
  }, [ref, active]);
}
