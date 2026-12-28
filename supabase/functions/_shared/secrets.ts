// Keys and tokens that must never leave the place they are in: not into a commit, not into another Studio.

export const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/, // GitLab personal access tokens
  /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}\b/, // OpenAI / Anthropic keys
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google API keys
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
];

export const hasSecret = (text: string): boolean => SECRET_PATTERNS.some((re) => re.test(text));
