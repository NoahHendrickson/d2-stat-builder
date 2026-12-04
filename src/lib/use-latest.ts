"use client";

import { useInsertionEffect, useRef } from "react";

/**
 * A ref that always holds the latest committed `value`, for callbacks and effects that
 * must read current props without re-subscribing when they change.
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useInsertionEffect(() => {
    ref.current = value;
  });
  return ref;
}
