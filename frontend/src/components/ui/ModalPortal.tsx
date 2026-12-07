"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface ModalPortalProps {
  isOpen?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

let openModalCount = 0;
let savedBodyOverflow = "";
let savedHtmlOverflow = "";
const closeStack: Array<() => void> = [];
let globalKeyListenerAttached = false;

function handleGlobalEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || closeStack.length === 0) return;
  const topClose = closeStack[closeStack.length - 1];
  if (topClose) {
    e.preventDefault();
    topClose();
  }
}

/**
 * Portals modals directly to document.body (escaping any transformed ancestor),
 * reference-counts background document scroll locking to prevent dual scrollbars,
 * and closes only the top-most open modal when the user presses Escape.
 */
export function ModalPortal({ isOpen = true, onClose, children }: ModalPortalProps) {
  const [mounted, setMounted] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!mounted || !isOpen) return;

    if (openModalCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      savedHtmlOverflow = document.documentElement.style.overflow;
      document.body.style.overflow = "hidden";
      document.documentElement.style.overflow = "hidden";
    }
    openModalCount += 1;

    const stableClose = () => onCloseRef.current();
    closeStack.push(stableClose);

    if (!globalKeyListenerAttached) {
      window.addEventListener("keydown", handleGlobalEscape);
      globalKeyListenerAttached = true;
    }

    return () => {
      const idx = closeStack.lastIndexOf(stableClose);
      if (idx !== -1) {
        closeStack.splice(idx, 1);
      }

      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
        document.documentElement.style.overflow = savedHtmlOverflow;
        if (globalKeyListenerAttached) {
          window.removeEventListener("keydown", handleGlobalEscape);
          globalKeyListenerAttached = false;
        }
      }
    };
  }, [mounted, isOpen]);

  if (!isOpen || !mounted) return null;
  return createPortal(children, document.body);
}
