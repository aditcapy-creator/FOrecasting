import React from 'react';
import { ThreatLevel } from '../types';

interface ThreatBadgeProps {
  level: ThreatLevel;
  compact?: boolean;
}

const STYLES: Record<ThreatLevel, { bg: string; text: string; border: string; label: string }> = {
  GREEN: {
    bg: 'bg-emerald-950/80',
    text: 'text-emerald-300',
    border: 'border-emerald-700/70',
    label: 'GREEN · Nominal',
  },
  YELLOW: {
    bg: 'bg-amber-950/80',
    text: 'text-amber-300',
    border: 'border-amber-700/70',
    label: 'YELLOW · Watch',
  },
  RED: {
    bg: 'bg-rose-950/80',
    text: 'text-rose-300',
    border: 'border-rose-700/70',
    label: 'RED · Action',
  },
};

export const ThreatBadge: React.FC<ThreatBadgeProps> = ({ level, compact = false }) => {
  const s = STYLES[level] || STYLES.GREEN;
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-xs font-mono font-semibold border rounded whitespace-nowrap shrink-0 ${s.bg} ${s.text} ${s.border}`}
    >
      {compact ? level : s.label}
    </span>
  );
};
