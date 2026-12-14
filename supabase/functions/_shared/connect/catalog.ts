// Tool servers whose addresses ARO has checked (docs/ARO_CONNECT.md, phase B). Each one was checked on 2026-12-14:
// it answers MCP at this address, and the ones marked 'oauth' publish sign-in details ARO can use (resource metadata,
// a sign-in server with PKCE S256, and either Client ID Metadata Documents or self-registration). Being listed only
// means ARO can connect; the user still chooses which tools ARO may use, and ARO's risk classes still apply.
//
// Not listed, because their sign-in only accepts apps registered by hand: Asana, HubSpot, the GitHub MCP server (use
// ARO's own GitHub connection). AWS's managed MCP server signs requests with AWS keys (planned with AWS roles).

export interface CatalogEntry {
  id: string;
  /** Shown on the card. */
  label: string;
  /** The default name for the server in ARO (letters, numbers, spaces, - or _). */
  name: string;
  url: string;
  auth: 'oauth' | 'none';
  what: string;
  category: 'work' | 'developer' | 'data' | 'design' | 'payments' | 'docs';
  /** Scopes for a read-only sign-in, where the sign-in server offers them. */
  readScopes?: string[];
  note?: string;
  /** Other names people use for it in a message (Chat suggests connecting it when one is mentioned). */
  aliases?: string[];
}

export const CATALOG: CatalogEntry[] = [
  { id: 'linear', label: 'Linear', name: 'Linear', url: 'https://mcp.linear.app/mcp', auth: 'oauth', category: 'work', what: 'Issues, projects and cycles.', readScopes: ['read'] },
  { id: 'notion', label: 'Notion', name: 'Notion', url: 'https://mcp.notion.com/mcp', auth: 'oauth', category: 'work', what: 'Pages, databases and search in your workspace.' },
  {
    id: 'atlassian', label: 'Atlassian (Jira, Confluence)', name: 'Atlassian', url: 'https://mcp.atlassian.com/v1/mcp', auth: 'oauth', category: 'work', aliases: ['Jira', 'Confluence'],
    what: 'Jira issues and Confluence pages.',
  },
  { id: 'sentry', label: 'Sentry', name: 'Sentry', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', category: 'developer', what: 'Errors, issues and releases.' },
  {
    id: 'supabase', label: 'Supabase', name: 'Supabase MCP', url: 'https://mcp.supabase.com/mcp', auth: 'oauth', category: 'data',
    what: 'Projects, database, functions and logs.',
    readScopes: ['organizations:read', 'projects:read', 'database:read', 'analytics:read', 'edge_functions:read', 'environment:read', 'storage:read'],
  },
  { id: 'neon', label: 'Neon', name: 'Neon', url: 'https://mcp.neon.tech/mcp', auth: 'oauth', category: 'data', what: 'Postgres projects, branches and queries.' },
  { id: 'gitlab', label: 'GitLab', name: 'GitLab MCP', url: 'https://gitlab.com/api/v4/mcp', auth: 'oauth', category: 'developer', what: 'Issues, merge requests and pipelines on gitlab.com.' },
  { id: 'vercel', label: 'Vercel', name: 'Vercel', url: 'https://mcp.vercel.com/', auth: 'oauth', category: 'developer', what: 'Projects, deployments and logs.' },
  {
    id: 'cloudflare-workers', label: 'Cloudflare Workers', name: 'Cloudflare Workers', url: 'https://bindings.mcp.cloudflare.com/mcp', auth: 'oauth', category: 'developer',
    what: 'Workers, KV, R2 and D1.',
  },
  {
    id: 'cloudflare-observability', label: 'Cloudflare Observability', name: 'Cloudflare Logs', url: 'https://observability.mcp.cloudflare.com/mcp', auth: 'oauth',
    category: 'developer', what: 'Logs and analytics for your Workers.',
  },
  { id: 'canva', label: 'Canva', name: 'Canva', url: 'https://mcp.canva.com/mcp', auth: 'oauth', category: 'design', what: 'Designs, templates and exports.' },
  {
    id: 'stripe', label: 'Stripe', name: 'Stripe', url: 'https://mcp.stripe.com/', auth: 'oauth', category: 'payments', what: 'Customers, payments, invoices and refunds.',
    note: 'ARO asks you every time before anything that moves money.',
  },
  {
    id: 'paypal', label: 'PayPal', name: 'PayPal', url: 'https://mcp.paypal.com/mcp', auth: 'oauth', category: 'payments', what: 'Invoices, orders and transactions.',
    note: 'ARO asks you every time before anything that moves money.',
  },
  { id: 'cloudflare-docs', label: 'Cloudflare docs', name: 'Cloudflare docs', url: 'https://docs.mcp.cloudflare.com/mcp', auth: 'none', category: 'docs', what: 'Search the Cloudflare documentation.' },
  { id: 'aws-knowledge', label: 'AWS Knowledge', name: 'AWS Knowledge', url: 'https://knowledge-mcp.global.api.aws/', auth: 'none', category: 'docs', what: 'Search AWS documentation and guidance.' },
  { id: 'huggingface', label: 'Hugging Face', name: 'Hugging Face', url: 'https://huggingface.co/mcp', auth: 'none', category: 'docs', what: 'Search models, datasets and papers.' },
  { id: 'deepwiki', label: 'DeepWiki', name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp', auth: 'none', category: 'docs', what: 'Questions about public GitHub repositories.' },
  { id: 'context7', label: 'Context7', name: 'Context7', url: 'https://mcp.context7.com/mcp', auth: 'none', category: 'docs', what: 'Up-to-date library and framework docs.' },
];

export function catalogEntry(id: string): CatalogEntry | null {
  return CATALOG.find((e) => e.id === id) ?? null;
}
