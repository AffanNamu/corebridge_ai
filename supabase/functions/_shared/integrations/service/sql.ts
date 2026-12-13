// What a piece of SQL does, before ARO runs it on the user's database (docs/SERVICE_CONNECTIONS.md): which
// statements remove or rewrite data, which change who can see what, and whether it can be tried first inside a
// transaction that is rolled back. This is a reading aid for the approval card, not a SQL parser: the database
// still decides, and the user always sees the whole SQL.

export interface SqlReview {
  /** Statements, roughly (strings, comments and function bodies don't split them). */
  statements: number;
  /** Plain-words warnings: data removed or rewritten, security turned off, access widened. */
  risks: string[];
  /** Only reads (SELECT, WITH … SELECT, EXPLAIN, SHOW). */
  readOnly: boolean;
  /** Why it can't run inside one transaction (so no test run first), or null. */
  notTransactional: string | null;
}

export const MAX_SQL_CHARS = 100_000;

/** Comments, string literals, quoted names and $$ bodies replaced, so keywords inside them don't count. */
export function maskSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i], next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? sql.length : end;
      out += ' ';
    } else if (c === '/' && next === '*') {
      // Block comments nest in Postgres.
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') depth++, i += 2;
        else if (sql[i] === '*' && sql[i + 1] === '/') depth--, i += 2;
        else i++;
      }
      out += ' ';
    } else if (c === "'") {
      const escapes = /[eE]/.test(sql[i - 1] ?? '') && !/[A-Za-z0-9_]/.test(sql[i - 2] ?? '');
      i++;
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') i += 2;
        else if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") break;
        else i++;
      }
      i++;
      out += "''";
    } else if (c === '"') {
      i++;
      while (i < sql.length && !(sql[i] === '"' && sql[i + 1] !== '"')) i += sql[i] === '"' ? 2 : 1;
      i++;
      out += '"x"';
    } else if (c === '$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end < 0 ? sql.length : end + tag[0].length;
        out += "''";
      } else {
        out += c;
        i++;
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The statements, masked, lower case, on one line each. */
export function sqlStatements(sql: string): string[] {
  return maskSql(sql).split(';').map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean);
}

const NAME = String.raw`((?:"x"|[a-z0-9_$]+)(?:\.(?:"x"|[a-z0-9_$]+))?)`;

export function reviewSql(sql: string): SqlReview {
  const statements = sqlStatements(sql);
  const risks: string[] = [];
  let notTransactional: string | null = null;
  let readOnly = statements.length > 0;
  const add = (r: string) => {
    if (!risks.includes(r) && risks.length < 12) risks.push(r);
  };
  for (const s of statements) {
    if (!/^(select|with|explain|show|values|table)\b/.test(s) || /^with\b.*\b(insert|update|delete|merge)\b/.test(s)) readOnly = false;
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^drop (table|schema|database|view|materialized view|function|procedure|type|extension|policy|trigger|index|sequence|role|user|owned|publication|bucket)\\b(?: if exists)? ?${NAME}?`).exec(s))) {
      add(`Removes ${m[1]} ${m[2] ?? ''}`.trim() + (/\bcascade\b/.test(s) ? ' and everything that depends on it (CASCADE)' : ''));
    }
    if ((m = new RegExp(`^truncate(?: table)? ${NAME}`).exec(s))) add(`Empties ${m[1]} (every row is deleted)`);
    if ((m = new RegExp(`^delete from(?: only)? ${NAME}`).exec(s))) add(/\bwhere\b/.test(s) ? `Deletes rows from ${m[1]}` : `Deletes every row in ${m[1]} (no WHERE)`);
    if ((m = new RegExp(`^update(?: only)? ${NAME}`).exec(s))) add(/\bwhere\b/.test(s) ? `Changes rows in ${m[1]}` : `Changes every row in ${m[1]} (no WHERE)`);
    if ((m = new RegExp(`^alter table(?: if exists)?(?: only)? ${NAME}.*\\bdrop (column|constraint)\\b`).exec(s))) add(`Removes a ${m[2]} from ${m[1]}`);
    if ((m = new RegExp(`^alter table(?: if exists)?(?: only)? ${NAME}.*\\balter (?:column )?\\S+ (?:set data )?type\\b`).exec(s))) add(`Changes a column type in ${m[1]} (existing values are converted)`);
    if ((m = new RegExp(`^alter table(?: if exists)?(?: only)? ${NAME}.*\\b(disable|no force) row level security\\b`).exec(s))) {
      add(`Turns off row level security on ${m[1]}: every API key can then read and write it`);
    }
    if (/^grant\b.*\bto\b.*\b(anon|public)\b/.test(s)) add('Gives access to anonymous users (anon or PUBLIC)');
    if (/^create policy\b.*\busing \( ?true ?\)/.test(s) || /^create policy\b.*\bwith check \( ?true ?\)/.test(s)) add('Adds a policy that allows every row (USING true)');
    if (/^revoke\b/.test(s)) add('Takes away permissions');
    if (/^(create|alter|drop) (role|user)\b/.test(s) || /^alter .* owner to\b/.test(s)) add('Changes database roles or ownership');
    if (/^(alter system|create database|drop database|vacuum|reindex .*concurrently|cluster)\b/.test(s) || /\bconcurrently\b/.test(s)) {
      notTransactional ??= `"${s.split(' ').slice(0, 3).join(' ')}…" can't run inside a transaction`;
    }
    if (/^(begin|start transaction|commit|end|rollback|abort|savepoint|release|prepare transaction)\b/.test(s)) {
      notTransactional ??= 'It manages its own transaction (BEGIN/COMMIT)';
    }
  }
  return { statements: statements.length, risks, readOnly, notTransactional };
}

/** The SQL inside a transaction with time limits, ending in COMMIT, or ROLLBACK for a test run. */
export function inTransaction(sql: string, end: 'commit' | 'rollback'): string {
  return `begin;\nset local lock_timeout = '10s';\nset local statement_timeout = '120s';\n${sql}\n;\n${end};`;
}
