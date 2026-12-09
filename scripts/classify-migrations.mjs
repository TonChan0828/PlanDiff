/**
 * 未適用 migration の SQL に、本番適用前の承認が必要な文があるかを判定する(P17-3)。
 * 完全な SQL パーサーではない。判定できないものは「承認が必要」に倒す。
 */

const DOLLAR_TAG = /^\$(?:[A-Za-z_]\w*)?\$/;

/**
 * コメント・文字列・dollar quote の中身を空白にする。行番号を保つため改行は残す。
 * 関数本体の `delete from` は適用時に実行されないので、ここで判定対象から外れる。
 * @param {string} sql
 */
function maskSql(sql) {
  let output = "";
  let index = 0;

  const blank = (end) => {
    output += sql.slice(index, end).replace(/[^\n]/g, " ");
    index = end;
  };
  const endOf = (terminator, from) => {
    const found = sql.indexOf(terminator, from);
    if (found === -1) throw new Error("unterminated SQL");
    return found + terminator.length;
  };

  while (index < sql.length) {
    const rest = sql.slice(index, index + 64);
    const char = sql[index];
    const dollar = DOLLAR_TAG.exec(rest)?.[0];

    if (rest.startsWith("--")) {
      const newline = sql.indexOf("\n", index);
      blank(newline === -1 ? sql.length : newline);
    } else if (rest.startsWith("/*")) {
      // PostgreSQL のブロックコメントは入れ子にできる
      let depth = 0;
      let cursor = index;
      do {
        if (cursor >= sql.length) throw new Error("unterminated SQL");
        if (sql.startsWith("/*", cursor)) {
          depth += 1;
          cursor += 2;
        } else if (sql.startsWith("*/", cursor)) {
          depth -= 1;
          cursor += 2;
        } else {
          cursor += 1;
        }
      } while (depth > 0);
      blank(cursor);
    } else if (char === "'") {
      const escapes = /(?:^|\W)[eE]$/.test(sql.slice(0, index));
      let cursor = index + 1;
      while (cursor < sql.length && sql[cursor] !== "'") {
        cursor += escapes && sql[cursor] === "\\" ? 2 : 1;
      }
      if (cursor >= sql.length) throw new Error("unterminated SQL");
      blank(cursor + 1);
    } else if (char === '"') {
      const end = endOf('"', index + 1);
      // 引用識別子は語として扱わない。ロール名 anon だけは判定に使う
      output += sql.slice(index, end) === '"anon"' ? " anon " : " ident ";
      index = end;
    } else if (dollar && !/\w/.test(sql[index - 1] ?? "")) {
      blank(endOf(dollar, index + dollar.length));
    } else {
      output += char;
      index += 1;
    }
  }
  return output;
}

/** @param {string} sql */
function statements(sql) {
  let line = 1;
  return maskSql(sql)
    .split(";")
    .map((chunk) => {
      const leading = /^\s*/.exec(chunk)[0];
      const startLine = line + (leading.match(/\n/g)?.length ?? 0);
      line += chunk.match(/\n/g)?.length ?? 0;
      return {
        text: chunk.replace(/\s+/g, " ").trim().toLowerCase(),
        line: startLine,
      };
    })
    .filter((statement) => statement.text);
}

/**
 * `alter table` 文が列を削除するかを返す。
 * @param {string} statement 小文字化し、空白を1つにまとめた `alter table` 文
 * @returns {boolean}
 */
function dropsColumn(statement) {
  // `column` は省略できるので、全ての drop を拾ってから安全な構文を除く。
  // 知らない構文は承認が必要な側に倒れる。
  return /\bdrop\b(?! (constraint|not null|default|identity|expression)\b)/.test(
    statement,
  );
}

const RULES = [
  [
    "drop-object",
    (s) => /^drop (table|schema|type|view|materialized view)\b/.test(s),
  ],
  ["drop-column", (s) => s.startsWith("alter table ") && dropsColumn(s)],
  [
    "alter-column-type",
    (s) =>
      s.startsWith("alter table ") &&
      /\balter (column )?\S+ (set data )?type\b/.test(s),
  ],
  ["rename", (s) => s.startsWith("alter ") && /\brename\b/.test(s)],
  ["drop-routine", (s) => /^drop (function|procedure|routine)\b/.test(s)],
  [
    "data-change",
    (s) =>
      /^(truncate|delete|update)\b/.test(s) ||
      (s.startsWith("with ") &&
        /\b(delete from|truncate|update \S+ set)\b/.test(s)),
  ],
  ["disable-rls", (s) => /\bdisable row level security\b/.test(s)],
  [
    "grant-anon",
    (s) =>
      /^(alter default privileges\b.*)?\bgrant\b.*\bto\b.*\banon\b/.test(s),
  ],
  ["do-block", (s) => /^do\b/.test(s)],
];

/**
 * @param {string} sql
 * @returns {{ rule: string, line: number }[]}
 */
export function classifySql(sql) {
  let parsed;
  try {
    parsed = statements(sql);
  } catch {
    return [{ rule: "unparseable", line: 1 }];
  }
  return parsed.flatMap(({ text, line }) =>
    RULES.filter(([, matches]) => matches(text)).map(([rule]) => ({
      rule,
      line,
    })),
  );
}

/** @param {{ file: string, sql: string }[]} files */
export function classifyMigrations(files) {
  const findings = files.flatMap(({ file, sql }) =>
    classifySql(sql).map((finding) => ({ file, ...finding })),
  );
  return { requiresApproval: findings.length > 0, findings };
}
