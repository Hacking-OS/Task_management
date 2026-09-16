import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

function readSession<T>(key: string | undefined, fallback: T): T {
  if (!key) return fallback;
  try {
    const raw = sessionStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeSession<T>(key: string | undefined, value: T): void {
  if (!key) return;
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota / private-mode failures.
  }
}

/** Persist a value in sessionStorage so a refresh restores the same UI state. */
export function useSessionState<T>(key: string | undefined, fallback: T): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => readSession(key, fallback));
  const keyRef = useRef(key);
  const skipWriteRef = useRef(false);

  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    skipWriteRef.current = true;
    setState(readSession(key, fallback));
  }, [key, fallback]);

  useEffect(() => {
    if (skipWriteRef.current) {
      skipWriteRef.current = false;
      return;
    }
    writeSession(key, state);
  }, [key, state]);

  return [state, setState];
}
