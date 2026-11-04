import React from 'react';

interface ConfidenceBadgeProps {
  confidence: 'high' | 'medium' | 'low';
  size?: 'sm' | 'md';
  showLabel?: boolean;
}

/**
 * Confidence indicator badge
 * - high: verde discreto (neutro/positivo)
 * - medium: giallo/arancio (attenzione)
 * - low: rosso (attenzione forte)
 */
export const ConfidenceBadge: React.FC<ConfidenceBadgeProps> = ({
  confidence,
  size = 'md',
  showLabel = true,
}) => {
  const configs = {
    high: {
      bg: 'bg-emerald-100 dark:bg-emerald-900/30',
      text: 'text-emerald-700 dark:text-emerald-300',
      border: 'border-emerald-200 dark:border-emerald-800',
      label: 'Alta',
      icon: '✓',
    },
    medium: {
      bg: 'bg-amber-100 dark:bg-amber-900/30',
      text: 'text-amber-700 dark:text-amber-300',
      border: 'border-amber-200 dark:border-amber-800',
      label: 'Media',
      icon: '⚠',
    },
    low: {
      bg: 'bg-red-100 dark:bg-red-900/30',
      text: 'text-red-700 dark:text-red-300',
      border: 'border-red-200 dark:border-red-800',
      label: 'Bassa',
      icon: '✗',
    },
  };

  const config = configs[confidence];
  const sizeClasses = size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-sm';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border ${config.bg} ${config.text} ${config.border} ${sizeClasses} font-medium`}
      title={`Confidenza: ${config.label}`}
      aria-label={`Confidenza ${config.label}`}
    >
      <span aria-hidden="true">{config.icon}</span>
      {showLabel && <span>{config.label}</span>}
    </span>
  );
};

/**
 * NeedsReview indicator - shows when a field/item needs user verification
 */
export const NeedsReviewBadge: React.FC<{
  needsReview: boolean;
  size?: 'sm' | 'md';
  className?: string;
}> = ({ needsReview, size = 'md', className = '' }) => {
  if (!needsReview) return null;

  const sizeClasses = size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-sm';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-300 border border-yellow-200 dark:border-yellow-800 ${sizeClasses} font-medium ${className}`}
      aria-label="Richiede verifica"
      title="Richiede verifica"
    >
      <span aria-hidden="true">⚠</span>
      <span>Verifica</span>
    </span>
  );
};

/**
 * Modified indicator - shows when user has edited a field
 */
export const ModifiedBadge: React.FC<{
  isModified: boolean;
  size?: 'sm' | 'md';
}> = ({ isModified, size = 'sm' }) => {
  if (!isModified) return null;

  const sizeClasses = size === 'sm' ? 'px-1.5 py-0.5 text-xs' : 'px-2 py-0.5 text-xs';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 ${sizeClasses} font-medium`}
      aria-label="Modificato"
      title="Modificato dall'utente"
    >
      <span aria-hidden="true">✎</span>
      <span>Modificato</span>
    </span>
  );
};