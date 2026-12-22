'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { directionOf } from '@/lib/textDirection';
import { PlanCard } from './PlanCard';

/** What an ```aro-plan block says it is ('image'), or null. */
export function planKindFrom(code: string): string | null {
  try {
    const kind = JSON.parse(code.trim()).kind;
    return kind === 'image' ? kind : null;
  } catch {
    return null;
  }
}

/** The plan id in an ```aro-plan block, or null. */
export function planIdFrom(code: string): string | null {
  try {
    const id = JSON.parse(code.trim()).plan_id;
    return typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Renders Markdown; ```aro-plan blocks become live plan cards. */
export function Markdown({ text, onOpenAsset, onAnswerInChat, onSend }: {
  text: string; onOpenAsset?: (id: string) => void; onAnswerInChat?: () => void; onSend?: (text: string) => void;
}) {
  return (
    <div className="prose-aro" dir={directionOf(text)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          // A plan card is a block of its own: keep it out of the code-block box and font.
          pre({ node, children, ...props }) {
            const first = node?.children?.[0];
            const cls = first && first.type === 'element' ? first.properties?.className : undefined;
            const isPlan = Array.isArray(cls) && cls.includes('language-aro-plan');
            if (isPlan && first && first.type === 'element') {
              const raw = first.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
              if (planIdFrom(raw)) return <>{children}</>;
            }
            return <pre {...props}>{children}</pre>;
          },
          code({ className, children, ...props }) {
            const lang = /language-([\w-]+)/.exec(className ?? '')?.[1];
            if (lang === 'aro-plan') {
              const id = planIdFrom(String(children));
              if (id) return <PlanCard planId={id} onOpenAsset={onOpenAsset} onAnswerInChat={onAnswerInChat} onSend={onSend} inChat kind={planKindFrom(String(children)) ?? undefined} />;
            }
            return <code className={className} {...props}>{children}</code>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
