// Password export parsing (pure TypeScript). Columns are matched by name, so exports from most
// password managers work: Google Password Manager, Chrome and Edge ("name,url,username,password,note"),
// Apple Passwords ("Title,URL,Username,Password,Notes,OTPAuth"), 1Password ("Title,Url,Username,Password,...,Notes"),
// Bitwarden ("name,...,login_uri,login_username,login_password"), LastPass ("url,username,password,totp,extra,name,..."),
// Firefox ("url,username,password,httpRealm,..."), Dashlane ("username,...,title,password,note,url,...") and
// Proton Pass ("type,name,url,email,username,password,note,...").

export interface CsvLogin {
  name: string | null;
  url: string;
  username: string;
  password: string;
  note: string | null;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

const ALIASES: Record<keyof CsvLogin, string[]> = {
  name: ["name", "title", "site", "account"],
  url: ["url", "website", "web site", "login_uri", "login uri", "origin_url", "website address", "address"],
  username: ["username", "user name", "login_username", "login", "user", "email", "email address"],
  password: ["password", "login_password", "pass"],
  note: ["note", "notes", "comment", "extra"],
};

export interface ParseResult {
  logins: CsvLogin[];
  skipped: number;
  columns: string[];
  error?: string;
}

export function parsePasswordExport(text: string): ParseResult {
  const rows = parseCsv(text);
  if (rows.length < 1) return { logins: [], skipped: 0, columns: [], error: "The file is empty." };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  // the first alias found wins, so "username" is preferred over "email" when a file has both
  const col = (k: keyof CsvLogin) => {
    for (const a of ALIASES[k]) {
      const i = header.indexOf(a);
      if (i >= 0) return i;
    }
    return -1;
  };
  const iEmail = header.indexOf("email");
  const iUrl = col("url");
  const iUser = col("username");
  const iPw = col("password");
  if (iUrl < 0 || iPw < 0) {
    return { logins: [], skipped: 0, columns: header, error: "This doesn't look like a password export: it needs url and password columns." };
  }
  const iName = col("name");
  const iNote = col("note");
  const logins: CsvLogin[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const url = (r[iUrl] ?? "").trim();
    const password = r[iPw] ?? "";
    // LastPass keeps secure notes as rows with the address http://sn; Bitwarden notes and cards have no address
    if (!url || /^https?:\/\/sn\/?$/i.test(url)) {
      skipped++;
      continue;
    }
    logins.push({
      name: iName >= 0 ? (r[iName] ?? "").trim() || null : null,
      url,
      username: (iUser >= 0 ? (r[iUser] ?? "").trim() : "") || (iEmail >= 0 ? (r[iEmail] ?? "").trim() : ""),
      password,
      note: iNote >= 0 ? (r[iNote] ?? "").trim() || null : null,
    });
  }
  return { logins, skipped, columns: header };
}
