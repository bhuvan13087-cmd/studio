import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Wraps a promise with a timeout. 
 * If the promise doesn't resolve within the specified time, it rejects.
 */
export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number = 10000): Promise<T> {
  let timeoutId: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error("Request timed out after 10 seconds. Please try again."));
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([promise, timeoutPromise]);
    return result as T;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Releases orphaned Radix modal pointer-events/scroll locks on document.body
 * when no modal dialog remains open.
 */
export function scheduleBodyUnlock(): () => void {
  if (typeof window === "undefined") return () => {};
  const clearIfIdle = () => {
    const hasOpenModal = document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
    );
    if (!hasOpenModal) {
      document.body.style.pointerEvents = "";
      document.body.style.overflow = "";
    }
  };
  const raf = window.requestAnimationFrame(clearIfIdle);
  const timer = window.setTimeout(clearIfIdle, 260);
  return () => {
    window.cancelAnimationFrame(raf);
    window.clearTimeout(timer);
  };
}
