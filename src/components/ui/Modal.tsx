import React, { useEffect, useRef } from 'react';
import { useSettling } from '../../hooks/useSettling';

/** Open modals, bottom to top: Escape closes only the last one (D53). */
const openModals: object[] = [];

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** What the modal shows now (form, question…): just after a change taps, Enter and closing are ignored (D69). */
  view?: unknown;
}

/**
 * Modal component for forms and dialogs.
 * - Closes on escape key press (only the top one when modals are stacked)
 * - Shows backdrop overlay
 * - Responsive sizing
 * - Dark mode support
 */
export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  size = 'md',
  view,
}) => {
  const settling = useSettling(view);
  const requestClose = () => {
    if (!settling) onClose();
  };
  // Latest requestClose without re-running the effect: a re-render must not change the stack order.
  const closeRef = useRef(requestClose);
  closeRef.current = requestClose;

  // Close on escape key
  useEffect(() => {
    if (!isOpen) return;
    const self = {};
    openModals.push(self);
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === self) closeRef.current();
    };
    document.addEventListener('keydown', handleEscape);
    document.body.style.overflow = 'hidden';
    return () => {
      openModals.splice(openModals.indexOf(self), 1);
      document.removeEventListener('keydown', handleEscape);
      if (openModals.length === 0) document.body.style.overflow = '';
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const sizeClasses = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
  };

  return (
    <div className="fixed !m-0 inset-0 z-50 flex items-center justify-center p-3 md:p-4 print-none">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm animate-fade-fast"
        onClick={requestClose}
      />
      {/* Modal content */}
      <div className={`relative bg-white dark:bg-brand-800 rounded-xl shadow-xl w-full ${sizeClasses[size]} max-h-[95vh] md:max-h-[90vh] overflow-y-auto animate-scale-in`}>
        <div className="flex items-center justify-between p-4 md:p-6 border-b border-gray-200 dark:border-brand-700">
          <h2 className="text-lg md:text-xl font-semibold text-gray-900 dark:text-white">{title}</h2>
          <button
            onClick={requestClose}
            className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-brand-700 text-gray-500 dark:text-gray-400 transition-colors"
            aria-label="Chiudi"
          >
            ✕
          </button>
        </div>
        <div
          className={`p-4 md:p-6 ${settling ? 'pointer-events-none' : ''}`}
          // Enter and Space press the focused button with a click that no pointer rule stops.
          onClickCapture={(e) => {
            if (!settling) return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
};