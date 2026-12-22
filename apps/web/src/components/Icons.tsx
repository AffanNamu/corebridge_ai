import {
  Ban, BarChart3, BookOpen, Box, CheckCircle2, Circle, CircuitBoard, Clapperboard, Code2, FileText, Folder, History, Image as ImageIcon,
  Images, LayoutGrid, Loader2, type LucideIcon, MessageSquare, Mic, Monitor, Moon, Music, Package, Presentation, ScanEye, Settings, Sun, XCircle,
} from 'lucide-react';
import { ACTIVE } from '@/lib/api';

/**
 * Line icons in the theme's greens, used instead of colour emoji so no unrelated colours enter the interface.
 * The Studio set matches the app's Material icons.
 */
export const STUDIO_ICONS: Record<string, LucideIcon> = {
  video: Clapperboard, music: Music, '3d': Box, image: ImageIcon, code: Code2, voice: Mic, research: BookOpen, vision: ScanEye, practice: Presentation, electronics: CircuitBoard,
};

export const KIND_ICONS: Record<string, LucideIcon> = {
  text: FileText, code: Code2, image: ImageIcon, audio: Music, video: Clapperboard, model3d: Box, document: FileText,
  dataset: BarChart3, other: Package,
};

export const NAV_ICONS = { chat: MessageSquare, studios: LayoutGrid, projects: Folder, library: Images, history: History, usage: BarChart3, settings: Settings };

export const THEME_ICONS = { system: Monitor, dark: Moon, light: Sun };

type GlyphProps = { size?: number; className?: string };

export function StudioGlyph({ id, size = 20, className = 'text-accent-text' }: GlyphProps & { id: string }) {
  const Icon = STUDIO_ICONS[id] ?? Package;
  return <Icon size={size} className={className} aria-hidden strokeWidth={1.75} />;
}

export function KindGlyph({ kind, size = 20, className = 'text-accent-text' }: GlyphProps & { kind: string }) {
  const Icon = KIND_ICONS[kind] ?? Package;
  return <Icon size={size} className={className} aria-hidden strokeWidth={1.75} />;
}

/** A job's state as an icon: done, failed and cancelled read differently by shape as well as colour. */
export function JobStateGlyph({ state, size = 16 }: { state: string; size?: number }) {
  const label = state.replace('_', ' ');
  if (state === 'completed') return <CheckCircle2 size={size} className="text-success" aria-label={label} />;
  if (state === 'failed') return <XCircle size={size} className="text-error" aria-label={label} />;
  if (state === 'cancelled') return <Ban size={size} className="text-text-muted" aria-label={label} />;
  if (ACTIVE.has(state)) return <Loader2 size={size} className="animate-spin text-accent-text motion-reduce:animate-none" aria-label={label} />;
  return <Circle size={size} className="text-text-muted" aria-label={label} />;
}
