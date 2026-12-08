import type { JournalSnapshot, PagePayment } from "./journal.js";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]!);
}

const link = (href: string, label: string): string =>
  `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;

function document(title: string, content: string, stylesheet = false): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>${stylesheet ? '<link rel="stylesheet" href="/dashboard.css">' : ""}</head>
<body><main>${content}</main></body></html>`;
}

export function articleHtml(article: { title: string; paragraphs: readonly string[] }): string {
  return document(article.title, `<article><header><p>Sample content</p>
<h1>${escapeHtml(article.title)}</h1></header>
${article.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}</article>`);
}

type Explorer = {
  transaction: (hash: string) => string;
  token: (badge: string) => string;
  account: (owner: string) => string;
};

export function dashboardHtml(snapshot: JournalSnapshot | undefined, explorer: Explorer, status: string): string {
  const title = "PageReceipt publisher dashboard";
  const heading = `<h1>${title}</h1><p>Receipt chain: ${escapeHtml(status)}</p>`;
  if (!snapshot) return document(title, heading, true);

  const groups = new Map<string, Array<PagePayment & { sequence: number }>>();
  for (const payment of snapshot.payments) {
    const group = groups.get(payment.badge) ?? [];
    group.push(payment);
    groups.set(payment.badge, group);
  }
  const rows = [...groups.entries()].map(([badge, payments]) => {
    const owners = new Set<string>();
    const totals = new Map<string, bigint>();
    for (const payment of payments) {
      owners.add(payment.owner);
      totals.set(payment.asset, (totals.get(payment.asset) ?? 0n) + BigInt(payment.amount));
    }
    const ownerLinks = [...owners].map((owner) => link(explorer.account(owner), owner));
    const visits = payments.map(({ slug, txHash, sequence, owner }) => {
      const anchor = snapshot.anchors.find(({ from, through }) => from <= sequence && sequence <= through);
      return `<li>${escapeHtml(slug)} · ${link(explorer.transaction(txHash), "Payment")} · ${anchor
        ? link(explorer.transaction(anchor.txHash), `Anchor ${anchor.from}–${anchor.through}`)
        : "Awaiting anchor"}${owners.size > 1 ? ` · ${link(explorer.account(owner), owner)}` : ""}</li>`;
    });
    const earned = [...totals].map(([asset, total]) => `${total} ${escapeHtml(asset)} atomic units`);
    return `<tr><th scope="row">${link(explorer.token(badge), badge)}</th><td>${ownerLinks.join("<br>")}</td>
<td>${payments.length}</td><td>${earned.join("<br>")}</td><td><ul>${visits.join("")}</ul></td></tr>`;
  });
  const latest = snapshot.anchors.at(-1);
  return document(title, `${heading}
<p>${latest ? `Latest anchor ${link(explorer.transaction(latest.txHash), `${latest.from}–${latest.through}`)}`
    : "No finalized batch anchors recorded."}</p>
<form method="post" action="/admin/anchor"><button type="submit">Anchor new receipts</button></form>
<div class="scroll"><table><caption>Paid crawler visits</caption><thead><tr>
<th scope="col">Agent badge</th><th scope="col">Owner at purchase</th><th scope="col">Pages read</th>
<th scope="col">Amount earned</th><th scope="col">Receipts</th></tr></thead>
<tbody>${rows.join("") || '<tr><td colspan="5">No paid visits yet.</td></tr>'}</tbody></table></div>`, true);
}
